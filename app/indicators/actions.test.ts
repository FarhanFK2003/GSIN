import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REPORT = "a5000000-0000-4000-8000-0000000000a5";
const INDICATOR = "15000000-0000-4000-8000-000000000015";

const state = {
  user: { id: OWNER } as { id: string } | null,
  reportOwner: OWNER,
  indicatorReport: REPORT as string | null,
  admin: null as ReturnType<typeof fakeAdmin> | null,
  adminCreated: 0,
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === "indicators"
              ? { data: state.indicatorReport ? { report_id: state.indicatorReport } : null, error: null }
              : { data: { analyst_id: state.reportOwner }, error: null },
        }),
      }),
    }),
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    state.adminCreated++;
    return state.admin!.client;
  }),
}));

const { addManualIndicator, editIndicator, extractReportIndicators } = await import("./actions");
const { POST } = await import("@/app/api/extract/retry/[reportId]/route");

beforeEach(() => {
  Object.assign(state, {
    user: { id: OWNER },
    reportOwner: OWNER,
    indicatorReport: REPORT,
    adminCreated: 0,
    admin: fakeAdmin({
      rpc: {
        add_manual_indicator: () => ({ data: { status: "created", indicator_id: INDICATOR } }),
        edit_indicator: () => ({ data: { status: "updated" } }),
        record_report_manual_indicators: () => ({ data: 0 }),
      },
      select: (table) =>
        table === "scam_reports" ? { data: { id: REPORT, title: "T", description: "D" } } : { data: [] },
    }),
  });
  // No AI configuration in tests unless a test sets it.
  vi.stubEnv("EXTRACTION_PROVIDER", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("addManualIndicator", () => {
  it("adds as the getUser() analyst for the report owner", async () => {
    expect(await addManualIndicator({ reportId: REPORT, type: "url", value: "  https://x.example  ", evidenceFileId: "" })).toEqual({ ok: true, status: "created" });
    expect(state.admin!.rpcCalls("add_manual_indicator")).toEqual([
      { p_report_id: REPORT, p_analyst_id: OWNER, p_type: "url", p_value: "https://x.example", p_evidence_file_id: null },
    ]);
  });

  it("refuses non-owners before any service-role use", async () => {
    state.reportOwner = OTHER;
    expect(await addManualIndicator({ reportId: REPORT, type: "url", value: "https://x" })).toEqual({
      ok: false,
      error: "Only the report author can add indicators.",
    });
    expect(state.adminCreated).toBe(0);
  });

  it("refuses unauthenticated callers", async () => {
    state.user = null;
    expect(await addManualIndicator({ reportId: REPORT, type: "url", value: "https://x" })).toEqual({
      ok: false,
      error: "Your session has expired. Sign in again.",
    });
  });

  it.each([
    ["unknown type", { reportId: REPORT, type: "email", value: "a@b" }],
    ["blank value", { reportId: REPORT, type: "url", value: "   " }],
    ["control characters", { reportId: REPORT, type: "url", value: "a\u0007b" }],
    ["overlong value", { reportId: REPORT, type: "url", value: "x".repeat(2049) }],
    ["bad report id", { reportId: "x", type: "url", value: "a" }],
    ["bad evidence id", { reportId: REPORT, type: "url", value: "a", evidenceFileId: "../x" }],
  ])("validates input: %s", async (_label, input) => {
    expect(await addManualIndicator(input)).toMatchObject({ ok: false });
    expect(state.adminCreated).toBe(0);
  });

  it("reports duplicates and foreign evidence clearly", async () => {
    state.admin = fakeAdmin({ rpc: { add_manual_indicator: () => ({ data: { status: "duplicate" } }) } });
    expect(await addManualIndicator({ reportId: REPORT, type: "url", value: "https://x" })).toEqual({ ok: true, status: "duplicate" });
    state.admin = fakeAdmin({ rpc: { add_manual_indicator: () => ({ error: { message: "violates foreign key", code: "23503" } as never }) } });
    expect(await addManualIndicator({ reportId: REPORT, type: "url", value: "https://x", evidenceFileId: INDICATOR })).toEqual({
      ok: false,
      error: "That evidence file does not belong to this report.",
    });
  });
});

describe("editIndicator", () => {
  it("corrects the value as the report owner", async () => {
    expect(await editIndicator(INDICATOR, " https://corrected.example ")).toEqual({ ok: true, status: "updated" });
    expect(state.admin!.rpcCalls("edit_indicator")).toEqual([{ p_indicator_id: INDICATOR, p_analyst_id: OWNER, p_raw_value: "https://corrected.example" }]);
  });

  it("refuses non-owners and unknown indicators before any service-role use", async () => {
    state.reportOwner = OTHER;
    expect(await editIndicator(INDICATOR, "x")).toEqual({ ok: false, error: "Only the report author can edit indicators." });
    state.reportOwner = OWNER;
    state.indicatorReport = null;
    expect(await editIndicator(INDICATOR, "x")).toEqual({ ok: false, error: "Only the report author can edit indicators." });
    expect(state.adminCreated).toBe(0);
  });

  it("maps a database ownership refusal to forbidden", async () => {
    state.admin = fakeAdmin({ rpc: { edit_indicator: () => ({ error: { message: "indicator_forbidden: only the report author" } }) } });
    expect(await editIndicator(INDICATOR, "x")).toEqual({ ok: false, error: "Only the report author can edit indicators." });
  });

  it("validates the id and value", async () => {
    expect(await editIndicator("x", "v")).toEqual({ ok: false, error: "Invalid indicator reference." });
    expect(await editIndicator(INDICATOR, "")).toMatchObject({ ok: false });
  });
});

describe("extractReportIndicators (Server Action)", () => {
  it("runs for the owner; missing AI configuration yields a descriptive failure and keeps manual entry working", async () => {
    const result = await extractReportIndicators(REPORT);
    expect(result).toMatchObject({
      ok: true,
      data: { status: "failed", error: "EXTRACTION_PROVIDER is not configured — set it to enable AI extraction." },
    });
    expect(state.admin!.rpcCalls("record_report_manual_indicators")).toEqual([{ p_report_id: REPORT }]);
  });

  it("refuses non-owners and invalid ids", async () => {
    state.reportOwner = OTHER;
    expect(await extractReportIndicators(REPORT)).toEqual({ ok: false, error: "Only the report author can run extraction." });
    expect(await extractReportIndicators("nope")).toEqual({ ok: false, error: "Invalid report reference." });
    expect(state.adminCreated).toBe(0);
  });
});

describe("POST /api/extract/retry/[reportId]", () => {
  const call = (reportId: string, headers: Record<string, string> = { origin: "http://localhost:3000", host: "localhost:3000" }) =>
    POST(new NextRequest(`http://localhost:3000/api/extract/retry/${reportId}`, { method: "POST", headers }), {
      params: Promise.resolve({ reportId }),
    });

  it.each([
    ["missing Origin", { host: "localhost:3000" }],
    ["cross-site Origin", { origin: "https://evil.example", host: "localhost:3000" }],
  ])("rejects %s before doing any work (CSRF)", async (_label, headers) => {
    const response = await call(REPORT, headers);
    expect(response.status).toBe(403);
    expect(state.adminCreated).toBe(0);
  });

  it("validates the report id", async () => {
    expect((await call("nope")).status).toBe(400);
  });

  it("returns 401 / 403 for unauthenticated and non-owner callers", async () => {
    state.user = null;
    expect((await call(REPORT)).status).toBe(401);
    state.user = { id: OWNER };
    state.reportOwner = OTHER;
    expect((await call(REPORT)).status).toBe(403);
  });

  it("re-runs extraction for the owner and returns the outcome", async () => {
    const response = await call(REPORT);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "failed", manualIndicatorsAdded: 0 });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("AI extraction rate limiting", () => {
  const configure = () => {
    vi.stubEnv("EXTRACTION_PROVIDER", "openai");
    vi.stubEnv("EXTRACTION_MODEL", "configured-model-id");
    vi.stubEnv("AI_API_KEY", "sk-test");
  };
  const aiFetch = vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ indicators: [] }) } }] }), { status: 200 }),
  );
  function adminWithQuota(decision: unknown, error?: { message: string }) {
    return fakeAdmin({
      rpc: {
        consume_ai_extraction_quota: () => (error ? { error } : { data: decision }),
        record_report_manual_indicators: () => ({ data: 0 }),
        record_ai_indicators: () => ({ data: 0 }),
      },
      select: (table) => (table === "scam_reports" ? { data: { id: REPORT, title: "T", description: "D" } } : { data: [] }),
    });
  }

  beforeEach(() => {
    aiFetch.mockClear();
    vi.stubGlobal("fetch", aiFetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("consumes quota with the getUser() analyst and the configured limits, then runs", async () => {
    configure();
    state.admin = adminWithQuota({ allowed: true });
    const result = await extractReportIndicators(REPORT);
    expect(result).toMatchObject({ ok: true, data: { status: "succeeded" } });
    expect(state.admin.rpcCalls("consume_ai_extraction_quota")).toEqual([
      {
        p_report_id: REPORT,
        p_analyst_id: OWNER,
        p_report_limit: 3,
        p_report_window_seconds: 600,
        p_analyst_limit: 20,
        p_analyst_window_seconds: 3600,
      },
    ]);
    expect(aiFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["report", /run several times for this report recently\. Try again in about 5 minutes/],
    ["analyst", /reached the AI extraction limit for now\. Try again in about 5 minutes/],
  ] as const)("refuses when the %s limit is exceeded, without running or calling the AI", async (scope, message) => {
    configure();
    state.admin = adminWithQuota({ allowed: false, scope, retry_after_seconds: 271 });
    const result = await extractReportIndicators(REPORT);
    expect(result).toEqual({ ok: false, rateLimited: true, retryAfterSeconds: 271, error: expect.stringMatching(message) });
    expect(state.admin.rpcCalls("record_report_manual_indicators")).toEqual([]);
    expect(aiFetch).not.toHaveBeenCalled();
  });

  it("returns HTTP 429 with Retry-After from the retry endpoint", async () => {
    configure();
    state.admin = adminWithQuota({ allowed: false, scope: "report", retry_after_seconds: 90 });
    const response = await POST(
      new NextRequest(`http://localhost:3000/api/extract/retry/${REPORT}`, {
        method: "POST",
        headers: { origin: "http://localhost:3000", host: "localhost:3000" },
      }),
      { params: Promise.resolve({ reportId: REPORT }) },
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("90");
    expect(await response.json()).toMatchObject({ rateLimited: true, retryAfterSeconds: 90, error: expect.stringMatching(/2 minutes/) });
  });

  it("fails closed when the limit cannot be checked", async () => {
    configure();
    state.admin = adminWithQuota(null, { message: "connection reset" });
    expect(await extractReportIndicators(REPORT)).toEqual({ ok: false, error: "Extraction could not run. Please try again." });
    expect(aiFetch).not.toHaveBeenCalled();
  });

  it("does not consume quota when AI is not configured (no paid call possible)", async () => {
    state.admin = adminWithQuota({ allowed: true });
    expect(await extractReportIndicators(REPORT)).toMatchObject({ ok: true, data: { status: "failed" } });
    expect(state.admin.rpcCalls("consume_ai_extraction_quota")).toEqual([]);
  });

  it("checks ownership and CSRF before any quota is consumed", async () => {
    configure();
    state.admin = adminWithQuota({ allowed: true });
    state.reportOwner = OTHER;
    expect(await extractReportIndicators(REPORT)).toEqual({ ok: false, error: "Only the report author can run extraction." });
    const crossSite = await POST(
      new NextRequest(`http://localhost:3000/api/extract/retry/${REPORT}`, {
        method: "POST",
        headers: { origin: "https://evil.example", host: "localhost:3000" },
      }),
      { params: Promise.resolve({ reportId: REPORT }) },
    );
    expect(crossSite.status).toBe(403);
    expect(state.adminCreated).toBe(0);
  });

  it("maps a database ownership refusal from the quota function to forbidden", async () => {
    configure();
    state.admin = adminWithQuota(null, { message: "ai_quota_forbidden: only the report author can run extraction" });
    expect(await extractReportIndicators(REPORT)).toEqual({ ok: false, error: "Only the report author can run extraction." });
  });
});

describe("normalization after manual entry and correction (Task 6)", () => {
  it("normalizes a newly added manual indicator", async () => {
    state.admin = fakeAdmin({
      rpc: {
        add_manual_indicator: () => ({ data: { status: "created", indicator_id: INDICATOR } }),
        apply_indicator_normalization: () => ({ data: { status: "normalized" } }),
      },
      select: () => ({ data: { id: INDICATOR, indicator_type: "phone_number", raw_value: "+1 (202) 555-0147" } }),
    });
    expect(await addManualIndicator({ reportId: REPORT, type: "phone_number", value: "+1 (202) 555-0147" })).toEqual({ ok: true, status: "created" });
    expect(state.admin.rpcCalls("apply_indicator_normalization")).toEqual([
      { p_indicator_id: INDICATOR, p_expected_raw_value: "+1 (202) 555-0147", p_normalized_value: "+12025550147", p_rule: "phone_e164_libphonenumber_v1" },
    ]);
  });

  it("re-normalizes after a correction, against the corrected raw value", async () => {
    state.admin = fakeAdmin({
      rpc: {
        edit_indicator: () => ({ data: { status: "updated" } }),
        apply_indicator_normalization: () => ({ data: { status: "normalized" } }),
      },
      select: () => ({ data: { id: INDICATOR, indicator_type: "url", raw_value: "https://NovaTrade-Capital.com/invest?utm_source=x" } }),
    });
    expect(await editIndicator(INDICATOR, "https://NovaTrade-Capital.com/invest?utm_source=x")).toEqual({ ok: true, status: "updated" });
    expect(state.admin.rpcCalls("apply_indicator_normalization")[0]).toMatchObject({
      p_expected_raw_value: "https://NovaTrade-Capital.com/invest?utm_source=x",
      p_normalized_value: "https://novatrade-capital.com/invest",
    });
  });

  it("does not normalize when nothing changed (duplicate entry, unchanged edit)", async () => {
    state.admin = fakeAdmin({
      rpc: {
        add_manual_indicator: () => ({ data: { status: "duplicate" } }),
        edit_indicator: () => ({ data: { status: "unchanged" } }),
      },
    });
    await addManualIndicator({ reportId: REPORT, type: "url", value: "https://x.example" });
    await editIndicator(INDICATOR, "https://x.example");
    expect(state.admin.rpcCalls("apply_indicator_normalization")).toEqual([]);
  });
});

describe("matching and relationship re-evaluation after manual entry and correction (Task 7)", () => {
  const REL = "e7000000-0000-4000-8000-0000000000e7";
  const PEER = "f7000000-0000-4000-8000-0000000000f7";

  function correctionAdmin(applyStatus: string) {
    return fakeAdmin({
      rpc: {
        edit_indicator: () => ({ data: { status: "updated" } }),
        apply_indicator_normalization: () => ({ data: { status: applyStatus } }),
        reevaluate_relationship: () => ({ data: { status: "needs_review" } }),
      },
      select: (table, q) => {
        if (table === "relationships") {
          return { data: [{ id: REL, indicator_a_id: PEER, indicator_b_id: INDICATOR, relationship_type: "exact_match", similarity_algorithm: null }] };
        }
        if (q.columns === "id, normalized_value") {
          return { data: [{ id: PEER, normalized_value: "https://novatrade.com/" }, { id: INDICATOR, normalized_value: "https://corrected.example/" }] };
        }
        if (q.columns === "report_id") return { data: { report_id: REPORT } };
        if (q.filters.some(([op]) => op === "not.is")) return { data: [] }; // matching: no normalized indicators
        if (q.columns === "id") return { data: [] }; // Task 8: no corroborated indicators
        return { data: { id: INDICATOR, indicator_type: "url", raw_value: "https://corrected.example" } };
      },
    });
  }

  it("a correction re-evaluates the indicator's relationships (audited as the Analyst), then re-runs matching", async () => {
    state.admin = correctionAdmin("normalized");
    expect(await editIndicator(INDICATOR, "https://corrected.example")).toEqual({ ok: true, status: "updated" });
    expect(state.admin.rpcCalls("reevaluate_relationship")).toEqual([
      { p_relationship_id: REL, p_value_a: "https://novatrade.com/", p_value_b: "https://corrected.example/", p_lead_similar: false, p_actor: OWNER },
    ]);
    const kinds = state.admin.calls.map((c) => (c.kind === "rpc" ? c.name : `${c.kind}:${c.name}`));
    expect(kinds.indexOf("reevaluate_relationship")).toBeGreaterThan(kinds.indexOf("apply_indicator_normalization"));
    expect(state.admin.updates.at(-1)!.values).toMatchObject({ matching_status: "succeeded" });
  });

  it("re-evaluates even when normalization did not apply (error / stale), so stale matches never stay valid", async () => {
    state.admin = correctionAdmin("stale");
    await editIndicator(INDICATOR, "https://corrected.example");
    expect(state.admin.rpcCalls("reevaluate_relationship")).toHaveLength(1);
  });

  it("re-evaluates once when normalization applied (no duplicate pass)", async () => {
    state.admin = correctionAdmin("flagged");
    await editIndicator(INDICATOR, "https://corrected.example");
    expect(state.admin.rpcCalls("reevaluate_relationship")).toHaveLength(1);
  });

  it("an unchanged correction touches no relationships", async () => {
    state.admin = fakeAdmin({ rpc: { edit_indicator: () => ({ data: { status: "unchanged" } }) } });
    await editIndicator(INDICATOR, "https://x.example");
    expect(state.admin.calls.filter((c) => c.kind === "rpc" && c.name !== "edit_indicator")).toEqual([]);
    expect(state.admin.updates).toEqual([]);
  });

  it("a new manual indicator triggers matching for its report", async () => {
    state.admin = fakeAdmin({
      rpc: {
        add_manual_indicator: () => ({ data: { status: "created", indicator_id: INDICATOR } }),
        apply_indicator_normalization: () => ({ data: { status: "normalized" } }),
      },
      select: (table, q) =>
        table === "relationships" || q.columns === "id" || q.filters.some(([op]) => op === "not.is")
          ? { data: [] }
          : { data: { id: INDICATOR, indicator_type: "url", raw_value: "https://x.example" } },
    });
    await addManualIndicator({ reportId: REPORT, type: "url", value: "https://x.example" });
    const matchingListing = state.admin.calls.find((c) => c.kind === "select" && (c.args as { filters: unknown[] }).filters.some((f) => (f as unknown[])[0] === "not.is"));
    expect(matchingListing!.args).toMatchObject({ filters: [["eq", "report_id", REPORT], ["not.is", "normalized_value", null]] });
    expect(state.admin.updates.at(-1)).toMatchObject({ id: REPORT, values: { matching_status: "succeeded" } });
  });
});

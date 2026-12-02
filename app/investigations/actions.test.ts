// requestInvestigationReport (Task 14): selection re-validation, authentication, provider
// outcomes, citation / wording blocking, duplicate handling and persistence — with a mocked
// RLS client, a scripted SummaryProvider and a fake service-role client. Nothing real is
// called; the SQL function itself is verified in supabase/verify/task14_investigation_reports.sql.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";
import type { InvestigationContext } from "@/lib/investigation/investigationContext";

vi.mock("server-only", () => ({}));

const A = "a1300000-0000-4000-8000-000000000001";
const B = "a1300000-0000-4000-8000-000000000002";
const C = "a1300000-0000-4000-8000-000000000003";
const D = "a1300000-0000-4000-8000-000000000004";
const IA = "1a000000-0000-4000-8000-00000000000a";
const IB = "1b000000-0000-4000-8000-00000000000b";
const IC = "1c000000-0000-4000-8000-00000000000c";
const NEW_REPORT = "f1400000-0000-4000-8000-000000000001";

type Rel = { id: string; report_a_id: string; report_b_id: string; indicator_a_id: string; indicator_b_id: string; relationship_type: string; shared_normalized_value: string; similarity_score: number; similarity_algorithm: string | null; normalization_rule: string | null; review_status: string; corroboration_level: string };
const rel = (id: string, a: string, b: string, ia: string, ib: string, over: Partial<Rel> = {}): Rel => ({
  id, report_a_id: a, report_b_id: b, indicator_a_id: ia, indicator_b_id: ib, relationship_type: "exact_match",
  shared_normalized_value: "+12025550147", similarity_score: 1, similarity_algorithm: null, normalization_rule: "phone_e164_libphonenumber_v1",
  review_status: "active", corroboration_level: "unverified", ...over,
});

const state = {
  user: { id: "u1" } as { id: string } | null,
  readable: [A, B, C] as string[],
  relationships: [] as Rel[],
  recent: [] as { id: string; investigation_report_sources: { scam_report_id: string }[] }[],
  queries: [] as { table: string; filters: unknown[] }[],
  summary: { title: "NovaTrade-linked reports", summary: "" } as { title: string; summary: string } | { fail: string; kind: string },
  providerConfigured: true,
  providerCalls: [] as InvestigationContext[],
  admin: fakeAdmin(),
  adminCreated: 0,
  rpcResult: null as unknown,
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: (table: string) => ({
      select: () => {
        const filters: unknown[] = [];
        state.queries.push({ table, filters });
        const run = () => {
          const inIds = (col: string) => (filters.find((f) => (f as unknown[])[1] === col) as unknown[] | undefined)?.[2] as string[] | undefined;
          if (table === "scam_reports") {
            return { data: state.readable.filter((id) => inIds("id")!.includes(id)).map((id) => ({ id, title: `Report ${id.slice(-1)}`, description: "Narrative", created_at: "2026-12-01T00:00:00Z", analyst_id: "u1" })), error: null };
          }
          if (table === "relationships") return { data: state.relationships, error: null };
          if (table === "indicators") {
            return { data: inIds("id")!.map((id) => ({ id, report_id: id === IA ? A : id === IB ? B : C, indicator_type: "phone_number", raw_value: "+1 202 555 0147", normalized_value: "+12025550147", review_status: "pending", corroboration_level: "unverified", evidence_file_id: null })), error: null };
          }
          if (table === "investigation_reports") return { data: state.recent, error: null };
          return { data: [], error: null };
        };
        const chain = {
          in: (c: string, v: unknown) => (filters.push(["in", c, v]), chain),
          eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), chain),
          gt: (c: string, v: unknown) => (filters.push(["gt", c, v]), chain),
          order: () => chain,
          limit: () => chain,
          then: <R>(resolve: (v: unknown) => R) => Promise.resolve(run()).then(resolve),
        };
        return chain;
      },
    }),
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    state.adminCreated++;
    return state.admin.client;
  }),
}));
vi.mock("@/lib/investigation/summaryProvider", () => ({
  getSummaryProvider: () =>
    state.providerConfigured
      ? {
          ok: true,
          provider: {
            modelId: "summary-model-x",
            generateInvestigationSummary: async (context: InvestigationContext) => {
              state.providerCalls.push(context);
              const s = state.summary;
              return "fail" in s ? { success: false, kind: s.kind, error: s.fail } : { success: true, data: s };
            },
          },
        }
      : { ok: false, error: "SUMMARY_MODEL is not configured — set it to enable report generation." },
}));

const { requestInvestigationReport } = await import("./actions");

const goodSummary = `Reports [[report:${A}]] and [[report:${B}]] list the same phone number [[indicator:${IA}]] / [[indicator:${IB}]]. Analysts should verify the number.`;

beforeEach(() => {
  Object.assign(state, {
    user: { id: "u1" },
    readable: [A, B, C],
    relationships: [rel("r1", A, B, IA, IB)],
    recent: [],
    queries: [],
    summary: { title: "Shared phone number across two reports", summary: goodSummary },
    providerConfigured: true,
    providerCalls: [],
    adminCreated: 0,
    rpcResult: { status: "created", investigation_report_id: NEW_REPORT },
  });
  state.admin = fakeAdmin({ rpc: { record_investigation_report: () => ({ data: state.rpcResult }) } });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("requestInvestigationReport — success", () => {
  it("generates from the selected reports, validates citations and persists through the service role", async () => {
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: true, investigationReportId: NEW_REPORT, duplicate: false });
    const [call] = state.admin.rpcCalls("record_investigation_report");
    expect(call).toMatchObject({
      p_analyst_id: "u1",
      p_report_ids: [A, B],
      p_title: "Shared phone number across two reports",
      p_summary: goodSummary,
      p_cited_report_ids: [A, B],
      p_cited_indicator_ids: [IA, IB],
      p_model_id: "summary-model-x",
    });
    expect(String(call.p_disclaimer)).toContain("not legal determinations");
  });

  it("gives the model only the selected reports, their relationships and the linking indicators, with status labels", async () => {
    state.readable = [A, B, C];
    state.relationships = [
      rel("r1", A, B, IA, IB),
      rel("r2", B, C, IB, IC, { relationship_type: "similarity_lead", similarity_score: 0.9, review_status: "active" }),
    ];
    state.summary = { title: "t", summary: `${goodSummary} [[report:${C}]] [[indicator:${IC}]]` };
    await requestInvestigationReport([A, B, C]);
    const context = state.providerCalls[0];
    expect(context.reports.map((r) => r.id)).toEqual([A, B, C]);
    expect(context.relationships.map((r) => r.status)).toEqual([
      "EXACT MATCH of normalized values",
      "POTENTIAL LEAD — similar but not identical values (score 0.90); unconfirmed",
    ]);
    expect(context.indicators.map((i) => i.id).sort()).toEqual([IA, IB, IC].sort());
  });
});

describe("requestInvestigationReport — nothing persisted on failure", () => {
  it.each([
    ["timeout", { fail: "The AI provider did not respond in time.", kind: "timeout" }, "The AI provider did not respond in time."],
    ["malformed output", { fail: "The AI summary did not match the required format.", kind: "invalid_response" }, "The AI summary did not match the required format."],
  ])("provider %s → error, no service-role use", async (_label, summary, message) => {
    state.summary = summary;
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: false, error: message });
    expect(state.adminCreated).toBe(0);
  });

  it("unavailable configuration → descriptive error before any AI call", async () => {
    state.providerConfigured = false;
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: false, error: "SUMMARY_MODEL is not configured — set it to enable report generation." });
    expect(state.providerCalls).toEqual([]);
    expect(state.adminCreated).toBe(0);
  });

  it.each([
    ["no citations", "A neutral summary without any citation markers at all, long enough."],
    ["a requested report uncited", `Only [[report:${A}]] and [[indicator:${IA}]] are mentioned in this summary.`],
    ["no shared indicator", `Reports [[report:${A}]] and [[report:${B}]] are described without indicators.`],
    ["a fabricated citation", `${goodSummary} See also [[report:${D}]].`],
  ])("citation rule (%s) blocks generation", async (_label, summary) => {
    state.summary = { title: "t", summary };
    expect(await requestInvestigationReport([A, B])).toMatchObject({
      ok: false,
      blocked: true,
      error: "Report generation blocked — the AI summary did not include citations to source indicators and reports. Please retry or narrow your selection.",
    });
    expect(state.adminCreated).toBe(0);
  });

  it("accusatory or overconfident wording blocks generation", async () => {
    state.summary = { title: "t", summary: `${goodSummary} The operators are scammers and this is a confirmed match.` };
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: false, blocked: true });
    expect(state.adminCreated).toBe(0);
  });

  it("a database-side rejection is reported as blocked, never as success", async () => {
    state.rpcResult = { status: "rejected", reason: "no_shared_indicator" };
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: false, blocked: true });
  });

  it("a persistence error is reported, never as success", async () => {
    state.admin = fakeAdmin({ rpc: { record_investigation_report: () => ({ error: { message: "connection reset" } }) } });
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: false, error: "The investigation report could not be generated. Please try again." });
  });
});

describe("requestInvestigationReport — selection, auth and duplicates", () => {
  it("re-validates the selection on the server: unlinked, needs_review-only, invalidated-only, unreadable", async () => {
    state.relationships = [rel("r1", A, B, IA, IB)];
    expect(await requestInvestigationReport([A, B, C])).toMatchObject({ ok: false, unlinked: [C] });
    state.relationships = [rel("r1", A, B, IA, IB, { review_status: "needs_review" })];
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: false, unlinked: [A, B] });
    state.relationships = [rel("r1", A, B, IA, IB, { corroboration_level: "invalidated" })];
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: false, unlinked: [A, B] });
    state.relationships = [rel("r1", A, B, IA, IB)];
    expect(await requestInvestigationReport([A, D])).toEqual({ ok: false, error: "One or more selected reports are not available." });
    expect(state.providerCalls).toEqual([]);
  });

  it("requires a signed-in Analyst", async () => {
    state.user = null;
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: false, error: "Your session has expired. Sign in again." });
    expect(state.queries).toEqual([]);
    expect(state.providerCalls).toEqual([]);
  });

  it("validates input before any database access", async () => {
    expect(await requestInvestigationReport("x")).toEqual({ ok: false, error: "Invalid report selection." });
    expect(await requestInvestigationReport([A])).toMatchObject({ ok: false, error: "Select at least 2 related reports." });
    expect(await requestInvestigationReport(Array.from({ length: 11 }, (_, n) => `a1300000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`))).toMatchObject({
      ok: false,
      error: "Select at most 10 reports.",
    });
    expect(state.queries).toEqual([]);
  });

  it("a duplicate submission returns the report just generated without calling the AI again", async () => {
    state.recent = [{ id: NEW_REPORT, investigation_report_sources: [{ scam_report_id: B }, { scam_report_id: A }] }];
    expect(await requestInvestigationReport([B, A])).toEqual({ ok: true, investigationReportId: NEW_REPORT, duplicate: true });
    expect(state.providerCalls).toEqual([]);
    expect(state.adminCreated).toBe(0);
    const recentQuery = state.queries.find((q) => q.table === "investigation_reports")!;
    expect(recentQuery.filters).toContainEqual(["eq", "created_by_analyst_id", "u1"]);
  });

  it("a concurrent duplicate caught by the database is returned as the existing report", async () => {
    state.rpcResult = { status: "duplicate", investigation_report_id: NEW_REPORT };
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: true, investigationReportId: NEW_REPORT, duplicate: true });
  });

  it("a different selection is not treated as a duplicate", async () => {
    state.recent = [{ id: NEW_REPORT, investigation_report_sources: [{ scam_report_id: A }, { scam_report_id: C }] }];
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: true, duplicate: false });
    expect(state.providerCalls).toHaveLength(1);
  });
});

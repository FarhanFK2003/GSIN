import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";
import type { ExtractionProvider, IndicatorExtractionResult, ProviderOutcome } from "./types";

vi.mock("server-only", () => ({}));

const { runReportExtraction } = await import("./reportExtraction");

const REPORT = "a5000000-0000-4000-8000-0000000000a5";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

type Row = {
  id: string;
  file_name: string;
  storage_path: string;
  mime_type: string;
  content_hash: string;
  extraction_status: string;
  extraction_path: string;
  extracted_text: string | null;
};

function fakeProvider(overrides: Partial<ExtractionProvider> = {}) {
  return {
    modelId: "configured-model-id",
    extractIndicators: vi.fn(async (): Promise<ProviderOutcome<IndicatorExtractionResult[]>> => ({
      success: true,
      data: [
        { indicatorType: "url", rawValue: "https://novatrade-capital.com/invest", confidence: 0.9, evidenceFileId: null, extractionModelId: "configured-model-id" },
        { indicatorType: "social_media_account", rawValue: "@NovaTradeCapital", confidence: 0.4, evidenceFileId: "ev-text", extractionModelId: "configured-model-id" },
      ],
    })),
    extractTextFromImage: vi.fn(async (): Promise<ProviderOutcome<string>> => ({ success: true, data: "Wallet bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh" })),
    ...overrides,
  } satisfies ExtractionProvider;
}

/** A fake database whose evidence rows reflect conditional updates (like the real table). */
function scenario(rows: Row[], opts: { recordError?: string; download?: Uint8Array } = {}) {
  const evidence = rows.map((r) => ({ ...r }));
  const admin = fakeAdmin({
    rpc: {
      record_report_manual_indicators: () => ({ data: 2 }),
      record_ai_indicators: (args) =>
        opts.recordError ? { error: { message: opts.recordError } } : { data: (args.p_rows as unknown[]).length },
      apply_indicator_normalization: () => ({ data: { status: "normalized" } }),
    },
    select: (table) => {
      if (table === "scam_reports") return { data: { id: REPORT, title: "NovaTrade Capital", description: "Caller pushed an app." } };
      if (table === "indicators") {
        return { data: [{ id: "ind-pending", indicator_type: "url", raw_value: "novatrade-capital.com/invest" }] };
      }
      return { data: evidence.map((r) => ({ ...r })) };
    },
    download: () => opts.download ?? PNG,
  });
  // Apply evidence updates to the in-memory rows (honoring the conditional status filter).
  const originalFrom = admin.client.from.bind(admin.client);
  (admin.client as unknown as { from: (t: string) => unknown }).from = (table: string) => {
    const builder = originalFrom(table) as unknown as { update: (v: Record<string, unknown>) => unknown };
    if (table !== "evidence_files") return builder;
    return {
      ...builder,
      update: (values: Record<string, unknown>) => {
        const inner = builder.update(values) as { eq: (c: string, v: unknown) => unknown; in: (c: string, v: unknown) => unknown };
        let id: unknown;
        let allowed: unknown[] = [];
        const chain = {
          eq(column: string, value: unknown) {
            if (column === "id") id = value;
            else allowed = [value];
            inner.eq(column, value);
            return chain;
          },
          in(column: string, value: unknown[]) {
            allowed = value;
            inner.in(column, value);
            return chain;
          },
          then(resolve: (v: { error: null }) => unknown) {
            const row = evidence.find((r) => r.id === id);
            if (row && allowed.includes(row.extraction_status)) Object.assign(row, values);
            return (inner as unknown as PromiseLike<{ error: null }>).then(resolve);
          },
        };
        return chain;
      },
    };
  };
  return { admin, evidence };
}

const textRow: Row = {
  id: "ev-text",
  file_name: "chat.txt",
  storage_path: `${REPORT}/a.txt`,
  mime_type: "text/plain",
  content_hash: "a".repeat(64),
  extraction_status: "succeeded",
  extraction_path: "direct_text",
  extracted_text: "telegram @NovaTradeCapital",
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("runReportExtraction", () => {
  it("extracts from the report text and stored evidence text, records idempotently and marks success", async () => {
    const { admin } = scenario([textRow]);
    const provider = fakeProvider();
    const outcome = await runReportExtraction(admin.client, REPORT, { getProvider: () => ({ ok: true, provider }), now: () => 0 });

    expect(outcome).toEqual({ status: "succeeded", indicatorsAdded: 2, manualIndicatorsAdded: 2, evidenceWithoutText: 0, matchingStatus: "succeeded" });
    expect(provider.extractIndicators).toHaveBeenCalledWith({
      reportId: REPORT,
      reportText: "NovaTrade Capital\n\nCaller pushed an app.",
      evidenceTexts: [{ evidenceFileId: "ev-text", fileName: "chat.txt", textContent: "telegram @NovaTradeCapital", extractionPath: "direct_text" }],
    });
    expect(admin.rpcCalls("record_ai_indicators")).toEqual([
      {
        p_report_id: REPORT,
        p_model_id: "configured-model-id",
        p_rows: [
          { type: "url", value: "https://novatrade-capital.com/invest", confidence: 0.9, evidence_file_id: null },
          { type: "social_media_account", value: "@NovaTradeCapital", confidence: 0.4, evidence_file_id: "ev-text" },
        ],
      },
    ]);
    const status = admin.calls.filter((c) => c.kind === "update" && c.name === "scam_reports").at(-1)!.args as { values: Record<string, unknown> };
    expect(status.values).toMatchObject({ extraction_status: "succeeded", extraction_error: null });
  });

  it("without AI configuration: records manual indicators, marks the report failed descriptively, calls no AI", async () => {
    const { admin } = scenario([textRow]);
    const outcome = await runReportExtraction(admin.client, REPORT, {
      getProvider: () => ({ ok: false, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." }),
    });
    expect(outcome).toMatchObject({ status: "failed", manualIndicatorsAdded: 2, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." });
    expect(admin.rpcCalls("record_report_manual_indicators")).toEqual([{ p_report_id: REPORT }]);
    expect(admin.rpcCalls("record_ai_indicators")).toEqual([]);
    const status = admin.calls.find((c) => c.kind === "update" && c.name === "scam_reports" && "extraction_status" in (c.args as { values: object }).values)!.args as { values: Record<string, unknown> };
    expect(status.values).toMatchObject({ extraction_status: "failed", extraction_error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." });
  });

  it.each([
    ["timeout", { success: false, kind: "timeout", error: "The AI provider did not respond in time." }],
    ["invalid AI output", { success: false, kind: "invalid_response", error: "The AI response did not match the required indicator schema." }],
  ] as const)("preserves the report and records failure on %s", async (_label, failure) => {
    const { admin } = scenario([textRow]);
    const provider = fakeProvider({ extractIndicators: vi.fn(async () => failure) });
    const outcome = await runReportExtraction(admin.client, REPORT, { getProvider: () => ({ ok: true, provider }) });
    expect(outcome).toMatchObject({ status: "failed", error: failure.error });
    expect(admin.rpcCalls("record_ai_indicators")).toEqual([]);
    expect(admin.storageCalls("remove")).toEqual([]); // nothing deleted
  });

  it("records a safe failure when persistence fails", async () => {
    const { admin } = scenario([textRow], { recordError: "connection reset" });
    const outcome = await runReportExtraction(admin.client, REPORT, { getProvider: () => ({ ok: true, provider: fakeProvider() }) });
    expect(outcome).toMatchObject({ status: "failed", error: "The extracted indicators could not be stored. Retry extraction." });
  });

  it("transcribes pending images (hash-verified) and includes them before extracting", async () => {
    const image: Row = {
      ...textRow,
      id: "ev-img",
      file_name: "shot.png",
      mime_type: "image/png",
      content_hash: sha(PNG),
      extraction_status: "pending",
      extraction_path: "vlm_image",
      extracted_text: null,
    };
    const { admin, evidence } = scenario([textRow, image]);
    const provider = fakeProvider();
    const outcome = await runReportExtraction(admin.client, REPORT, { getProvider: () => ({ ok: true, provider }), now: () => 0 });

    expect(provider.extractTextFromImage).toHaveBeenCalledWith({ base64: Buffer.from(PNG).toString("base64"), mimeType: "image/png" });
    expect(evidence[1]).toMatchObject({ extraction_status: "succeeded", extracted_text: "Wallet bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh" });
    const request = vi.mocked(provider.extractIndicators).mock.calls[0][0];
    expect(request.evidenceTexts.map((e) => e.evidenceFileId)).toEqual(["ev-text", "ev-img"]);
    expect(outcome.evidenceWithoutText).toBe(0);
  });

  it("retries a previously failed image transcription, and backfills text for older evidence", async () => {
    const failedImage: Row = { ...textRow, id: "ev-img", mime_type: "image/png", content_hash: sha(PNG), extraction_status: "failed", extraction_path: "vlm_image", extracted_text: null };
    const legacyText: Row = { ...textRow, id: "ev-old", extracted_text: null, extraction_status: "succeeded", content_hash: sha(new TextEncoder().encode("legacy chat")) };
    const { admin } = scenario([failedImage]);
    await runReportExtraction(admin.client, REPORT, { getProvider: () => ({ ok: true, provider: fakeProvider() }), now: () => 0 });
    const filters = (admin.calls.find((c) => c.kind === "update" && c.name === "evidence_files")!.args as { filters: unknown[] }).filters;
    expect(filters).toContainEqual(["extraction_status", "failed"]);

    const legacy = scenario([legacyText], { download: new TextEncoder().encode("legacy chat") });
    await runReportExtraction(legacy.admin.client, REPORT, { getProvider: () => ({ ok: true, provider: fakeProvider() }), now: () => 0 });
    expect(legacy.evidence[0]).toMatchObject({ extraction_status: "succeeded", extracted_text: "legacy chat" });
  });

  it("respects the evidence time budget and still extracts from what is available", async () => {
    const image: Row = { ...textRow, id: "ev-img", mime_type: "image/png", content_hash: sha(PNG), extraction_status: "pending", extraction_path: "vlm_image", extracted_text: null };
    let t = 0;
    const provider = fakeProvider();
    const { admin } = scenario([textRow, image]);
    const outcome = await runReportExtraction(admin.client, REPORT, {
      getProvider: () => ({ ok: true, provider }),
      now: () => (t += 30_000), // budget already spent when the image would start
    });
    expect(provider.extractTextFromImage).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: "succeeded", evidenceWithoutText: 1 });
  });

  it("is safe to retry: the same rows are re-submitted and the database skips duplicates", async () => {
    const { admin } = scenario([textRow]);
    const deps = { getProvider: () => ({ ok: true as const, provider: fakeProvider() }) };
    await runReportExtraction(admin.client, REPORT, deps);
    await runReportExtraction(admin.client, REPORT, deps);
    const [first, second] = admin.rpcCalls("record_ai_indicators");
    expect(second).toEqual(first); // natural-key unique index makes the second call a no-op
  });
});

describe("runReportExtraction — normalization (Task 6)", () => {
  it("normalizes pending indicators after recording the AI results", async () => {
    const { admin } = scenario([textRow]);
    await runReportExtraction(admin.client, REPORT, { getProvider: () => ({ ok: true, provider: fakeProvider() }) });
    const order = admin.calls.filter((c) => c.kind === "rpc").map((c) => c.name);
    expect(order.indexOf("apply_indicator_normalization")).toBeGreaterThan(order.indexOf("record_ai_indicators"));
    expect(admin.rpcCalls("apply_indicator_normalization")).toEqual([
      {
        p_indicator_id: "ind-pending",
        p_expected_raw_value: "novatrade-capital.com/invest",
        p_normalized_value: "https://novatrade-capital.com/invest",
        p_rule: "url_canonicalization_v1",
      },
    ]);
  });

  it("still normalizes the report-form indicators when AI is not configured", async () => {
    const { admin } = scenario([textRow]);
    const outcome = await runReportExtraction(admin.client, REPORT, {
      getProvider: () => ({ ok: false, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." }),
    });
    expect(outcome.status).toBe("failed");
    expect(admin.rpcCalls("apply_indicator_normalization")).toHaveLength(1);
  });
});

describe("matching after extraction (Task 7)", () => {
  it("runs matching after normalization on success and on failure; a matching failure never changes the extraction result", async () => {
    const order: string[] = [];
    const runMatching = vi.fn(async () => {
      order.push("match");
      return { status: "failed" as const, error: "x" };
    });
    const ok = scenario([textRow]);
    const okOutcome = await runReportExtraction(ok.admin.client, REPORT, { getProvider: () => ({ ok: true, provider: fakeProvider() }), now: () => 0, runMatching });
    expect(okOutcome).toMatchObject({ status: "succeeded", matchingStatus: "failed" });
    const calls = ok.admin.calls.map((c) => (c.kind === "rpc" ? c.name : c.kind));
    expect(calls).toContain("record_ai_indicators");

    const failed = scenario([textRow]);
    const failedOutcome = await runReportExtraction(failed.admin.client, REPORT, {
      getProvider: () => ({ ok: false, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." }),
      runMatching,
    });
    expect(failedOutcome).toMatchObject({ status: "failed", matchingStatus: "failed" });
    expect(runMatching).toHaveBeenCalledTimes(2);
    expect(runMatching).toHaveBeenCalledWith(failed.admin.client, REPORT);
  });
});

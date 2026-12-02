// Task 9 checkpoint — the TypeScript half of the backend chain.
//
// supabase/verify/task9_backend_chain.sql drives the real SQL functions with the values
// this test proves the TypeScript layer produces (normalized values, rules, lead score,
// independence verdicts), and the orchestration test below proves one extraction run
// issues the backend calls in chain order: manual values → AI rows → normalization →
// matching (record_relationship) → corroboration → report status.
import { describe, expect, it, vi } from "vitest";
import type { ExtractionProvider, IndicatorExtractionResult, ProviderOutcome } from "@/lib/extraction/types";
import { evaluateIndependence } from "@/lib/matching/independenceChecker";
import { classifyPair } from "@/lib/matching/matchRules";
import { normalizeIndicatorDetailed } from "@/lib/normalization/normalizeIndicator";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const { runReportExtraction } = await import("@/lib/extraction/reportExtraction");

describe("chain values used by supabase/verify/task9_backend_chain.sql", () => {
  it.each([
    ["url", "HTTPS://NovaTrade-Capital.com/invest?utm_source=tg", "https://novatrade-capital.com/invest", "url_canonicalization_v1"],
    ["url", "https://novatrade-capital.com/invest", "https://novatrade-capital.com/invest", "url_canonicalization_v1"],
    ["url", "https://www.novatrade-capital.net/invest", "https://www.novatrade-capital.net/invest", "url_canonicalization_v1"],
    ["phone_number", "+1 202 555 0147", "+12025550147", "phone_e164_libphonenumber_v1"],
    ["phone_number", "+1 (202) 555-0147", "+12025550147", "phone_e164_libphonenumber_v1"],
  ] as const)("normalizes %s %s → %s (%s)", (type, raw, normalized, rule) => {
    expect(normalizeIndicatorDetailed(type, raw)).toMatchObject({ normalizedValue: normalized, normalizationRule: rule });
  });

  it("classifies the chain pairs: exact URL, exact phone, URL lead 0.7", () => {
    const r1Url = { id: "a", reportId: "r1", type: "url" as const, normalizedValue: "https://novatrade-capital.com/invest" };
    expect(classifyPair(r1Url, { id: "b", reportId: "r2", type: "url", normalizedValue: "https://novatrade-capital.com/invest" })).toEqual({
      type: "exact_match",
      score: 1,
    });
    expect(
      classifyPair({ id: "c", reportId: "r1", type: "phone_number", normalizedValue: "+12025550147" }, { id: "d", reportId: "r2", type: "phone_number", normalizedValue: "+12025550147" }),
    ).toEqual({ type: "exact_match", score: 1 });
    expect(classifyPair(r1Url, { id: "e", reportId: "r2", type: "url", normalizedValue: "https://www.novatrade-capital.net/invest" })).toEqual({
      type: "similarity_lead",
      score: 0.7,
      algorithm: "url_tld_subdomain_v1",
    });
  });

  it("independence verdicts: URL pair independent, manual phones (no evidence file) not", () => {
    expect(
      evaluateIndependence(
        { indicatorId: "a", analystId: "u1", evidenceFileId: "e1", contentHash: "a".repeat(64) },
        { indicatorId: "b", analystId: "u2", evidenceFileId: "e2", contentHash: "b".repeat(64) },
      ),
    ).toEqual({ isIndependent: true });
    expect(
      evaluateIndependence(
        { indicatorId: "c", analystId: "u1", evidenceFileId: null, contentHash: null },
        { indicatorId: "d", analystId: "u2", evidenceFileId: null, contentHash: null },
      ),
    ).toEqual({ isIndependent: false, reason: "no_evidence_file" });
  });
});

describe("one extraction run drives the whole backend chain in order", () => {
  it("manual values → AI rows → normalization → matching → corroboration → status", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const R1 = "10000000-0000-4000-8000-000000000001";
    const R2 = "20000000-0000-4000-8000-000000000002";
    const OWN = "00000000-0000-4000-8000-000000000011";
    const PEER = "00000000-0000-4000-8000-000000000022";
    const provider = {
      modelId: "chain-test-model",
      extractIndicators: vi.fn(async (): Promise<ProviderOutcome<IndicatorExtractionResult[]>> => ({
        success: true,
        data: [
          {
            indicatorType: "url",
            rawValue: "HTTPS://NovaTrade-Capital.com/invest?utm_source=tg",
            confidence: 0.92,
            evidenceFileId: null,
            extractionModelId: "chain-test-model",
          },
        ],
      })),
      extractTextFromImage: vi.fn(async (): Promise<ProviderOutcome<string>> => ({ success: true, data: "" })),
    } satisfies ExtractionProvider;

    const admin = fakeAdmin({
      rpc: {
        record_report_manual_indicators: () => ({ data: 0 }),
        record_ai_indicators: () => ({ data: 1 }),
        apply_indicator_normalization: () => ({ data: { status: "normalized" } }),
        record_relationship: () => ({ data: { status: "created" } }),
        recalculate_indicator_corroboration: (a) => ({ data: { status: a.p_indicator_id === OWN ? "corroborated" : "unchanged" } }),
      },
      select: (table, q) => {
        if (table === "scam_reports") return { data: { id: R2, title: "T", description: "D" } };
        if (table === "evidence_files" || table === "relationships") return { data: [] };
        if (q.filters.some(([op, col]) => op === "eq" && col === "normalization_rule")) {
          return { data: [{ id: OWN, indicator_type: "url", raw_value: "HTTPS://NovaTrade-Capital.com/invest?utm_source=tg" }] };
        }
        if (q.columns === "id") return { data: [] };
        const peer = { id: PEER, report_id: R1, indicator_type: "url", normalized_value: "https://novatrade-capital.com/invest" };
        const own = { id: OWN, report_id: R2, indicator_type: "url", normalized_value: "https://novatrade-capital.com/invest" };
        return { data: q.filters.some(([op]) => op === "neq") ? [peer] : [own] };
      },
    });

    const outcome = await runReportExtraction(admin.client, R2, { getProvider: () => ({ ok: true, provider }), now: () => 0 });

    expect(outcome).toMatchObject({ status: "succeeded", indicatorsAdded: 1, matchingStatus: "succeeded" });
    const sequence = admin.calls
      .filter((c) => c.kind === "rpc" || c.kind === "update")
      .map((c) => (c.kind === "rpc" ? c.name : `update ${c.name} ${Object.keys((c.args as { values: object }).values)[0]}`));
    expect(sequence).toEqual([
      "record_report_manual_indicators",
      "record_ai_indicators",
      "apply_indicator_normalization",
      "recalculate_indicator_corroboration", // re-evaluation after the value changed (no relationships yet)
      "record_relationship",
      "recalculate_indicator_corroboration",
      "recalculate_indicator_corroboration",
      "update scam_reports matching_status",
      "update scam_reports extraction_status",
    ]);
    expect(admin.rpcCalls("apply_indicator_normalization")[0]).toMatchObject({
      p_normalized_value: "https://novatrade-capital.com/invest",
      p_rule: "url_canonicalization_v1",
    });
    expect(admin.rpcCalls("record_relationship")[0]).toMatchObject({
      p_indicator_x: PEER,
      p_report_x: R1,
      p_indicator_y: OWN,
      p_report_y: R2,
      p_type: "exact_match",
      p_similarity_score: 1,
      p_similarity_algorithm: null,
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import { buildInvestigationContext, indicatorStatus, relationshipStatus } from "./investigationContext";
import type { SummaryOutcome, SummaryProvider } from "./summaryProvider";

vi.mock("server-only", () => ({}));

const { generateInvestigationReport, SummaryProviderError } = await import("./reportGenerator");
const { CitationValidationError, GuardrailError, INVESTIGATION_DISCLAIMER } = await import("./citations");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, C] = [id(1), id(2), id(3)];
const [IA, IB, IC, IX] = [id(11), id(12), id(13), id(19)];

const relationship = (rid: string, a: string, b: string, ia: string, ib: string, over: Record<string, unknown> = {}) => ({
  id: rid,
  report_a_id: a,
  report_b_id: b,
  indicator_a_id: ia,
  indicator_b_id: ib,
  relationship_type: "exact_match" as const,
  shared_normalized_value: "v",
  similarity_score: 1,
  similarity_algorithm: null,
  normalization_rule: "r",
  review_status: "active",
  corroboration_level: "unverified",
  ...over,
});
const indicator = (iid: string, report: string, over: Record<string, unknown> = {}) => ({
  id: iid,
  report_id: report,
  indicator_type: "url",
  raw_value: `https://${iid.slice(-2)}.example/`,
  normalized_value: `https://${iid.slice(-2)}.example/`,
  review_status: "pending",
  corroboration_level: "unverified",
  evidence_file_id: null,
  ...over,
});
const reports = [A, B, C].map((r) => ({ id: r, title: `R${r.slice(-1)}`, description: "x".repeat(3000), created_at: "2026-12-01T00:00:00Z", analyst_id: r === A ? "me" : "other" }));

const context = buildInvestigationContext({
  viewerId: "me",
  reports,
  relationships: [
    relationship("r1", A, B, IA, IB),
    relationship("r2", B, C, IB, IC, { relationship_type: "similarity_lead", similarity_score: 0.9 }),
    relationship("r3", A, C, IX, IC, { review_status: "needs_review" }),
    relationship("rx", A, id(9), IA, id(99)), // to an unselected report: excluded
  ],
  indicators: [indicator(IA, A), indicator(IB, B, { review_status: "flagged" }), indicator(IC, C), indicator(IX, A, { corroboration_level: "disputed" })],
  evidence: [],
});

describe("buildInvestigationContext", () => {
  it("only relationships between selected reports, each with an explicit status", () => {
    expect(context.relationships.map((r) => [r.id, r.status, r.countsAsEvidence])).toEqual([
      ["r1", "EXACT MATCH of normalized values", true],
      ["r2", "POTENTIAL LEAD — similar but not identical values (score 0.90); unconfirmed", true],
      ["r3", "NEEDS REVIEW — no longer satisfies its matching rule; not evidence", false],
    ]);
  });

  it("shared indicators come only from linking relationships; needs_review endpoints are not shared", () => {
    expect(context.sharedIndicatorIds.sort()).toEqual([IA, IB, IC].sort());
    expect(context.indicators.map((i) => i.id).sort()).toEqual([IA, IB, IC, IX].sort());
    expect(context.indicators.find((i) => i.id === IX)!.status).toBe("DISPUTED by an Analyst");
    expect(context.indicators.find((i) => i.id === IB)!.status).toBe("unverified; flagged for review");
  });

  it("truncates descriptions and does not reveal other Analysts' identities", () => {
    expect(context.reports[0].description).toHaveLength(1500);
    expect(context.reports.map((r) => r.submitted)).toEqual([
      "2026-12-01 by the requesting Analyst",
      "2026-12-01 by another Analyst",
      "2026-12-01 by another Analyst",
    ]);
    expect(JSON.stringify(context)).not.toContain("other\"");
  });

  it("labels Analyst decisions and invalidated / disputed relationships as not evidence", () => {
    expect(relationshipStatus({ relationship_type: "exact_match", review_status: "active", corroboration_level: "invalidated", similarity_score: 1 })).toMatch(/not evidence/);
    expect(relationshipStatus({ relationship_type: "exact_match", review_status: "active", corroboration_level: "disputed", similarity_score: 1 })).toMatch(/not evidence/);
    expect(relationshipStatus({ relationship_type: "exact_match", review_status: "active", corroboration_level: "human-reviewed", similarity_score: 1 })).toBe(
      "EXACT MATCH of normalized values — reviewed by an Analyst",
    );
    expect(indicatorStatus({ corroboration_level: "corroborated", review_status: "pending" })).toBe("corroborated by independent evidence (automated)");
  });
});

const providerReturning = (outcome: SummaryOutcome): SummaryProvider => ({ modelId: "m-1", generateInvestigationSummary: async () => outcome });

describe("generateInvestigationReport", () => {
  const good = `[[report:${A}]], [[report:${B}]] and [[report:${C}]] share [[indicator:${IA}]] = [[indicator:${IB}]]; [[indicator:${IC}]] is a potential lead.`;

  it("returns the summary with its citations, the fixed disclaimer and the model id", async () => {
    const report = await generateInvestigationReport({ reportIds: [A, B, C], context }, providerReturning({ success: true, data: { title: "T", summary: good } }));
    expect(report).toEqual({
      title: "T",
      summary: good,
      citedSourceReports: [A, B, C],
      citedIndicators: [IA, IB, IC],
      disclaimer: INVESTIGATION_DISCLAIMER,
      modelId: "m-1",
    });
  });

  it("provider failure → SummaryProviderError with the provider's safe message", async () => {
    await expect(
      generateInvestigationReport({ reportIds: [A, B, C], context }, providerReturning({ success: false, kind: "timeout", error: "The AI provider did not respond in time." })),
    ).rejects.toMatchObject({ constructor: SummaryProviderError, message: "The AI provider did not respond in time.", kind: "timeout" });
  });

  it("citing only the needs_review relationship's disputed indicator is not citing a shared indicator", async () => {
    const summary = `[[report:${A}]] [[report:${B}]] [[report:${C}]] mention [[indicator:${IX}]].`;
    await expect(generateInvestigationReport({ reportIds: [A, B, C], context }, providerReturning({ success: true, data: { title: "T", summary } }))).rejects.toBeInstanceOf(
      CitationValidationError,
    );
  });

  it("wording in the title is checked too", async () => {
    await expect(
      generateInvestigationReport({ reportIds: [A, B, C], context }, providerReturning({ success: true, data: { title: "Scam ring proven", summary: good } })),
    ).rejects.toBeInstanceOf(GuardrailError);
  });
});

import { describe, expect, it } from "vitest";
import {
  POTENTIAL_LEAD_LABEL,
  buildGraph,
  indicatorClasses,
  relationshipClasses,
  relationshipLabel,
} from "./buildGraph";
import { E1, E2, R1, R2, R3, VIEWER, evidenceRows, indicatorRows, relationshipRows, reportRows } from "./graphFixtures";

const graph = () =>
  buildGraph({ viewerId: VIEWER, reports: reportRows, evidence: evidenceRows, indicators: indicatorRows, relationships: relationshipRows });

describe("buildGraph", () => {
  it("maps reports, indicators (by category), relationships and evidence metadata", () => {
    const g = graph();
    expect(g.reports.map((r) => r.id)).toEqual([R1, R2, R3]);
    expect(g.indicators.map((i) => `${i.id}:${i.type}`)).toEqual([
      "i1:url",
      "i2:url",
      "i3:url",
      "i4:phone_number",
      "i5:phone_number",
      "i6:company_identity",
    ]);
    expect(g.relationships[0]).toEqual({
      id: "rel-exact",
      reportAId: R1,
      reportBId: R2,
      indicatorAId: "i1",
      indicatorBId: "i2",
      type: "exact_match",
      sharedNormalizedValue: "https://novatrade-capital.com/invest",
      similarityScore: 1,
      normalizationRule: "url_canonicalization_v1",
      similarityAlgorithm: null,
      discoveryTimestamp: "2026-12-01T11:10:00Z",
      reviewStatus: "active",
      corroborationLevel: "unverified",
    });
    expect(g.evidence).toEqual([
      { id: E1, reportId: R1, fileName: "chat-r1.txt", mimeType: "text/plain", sizeBytes: 120 },
      { id: E2, reportId: R2, fileName: "screenshot.png", mimeType: "image/png", sizeBytes: 2048 },
    ]);
    expect(g.truncated).toBe(false);
    expect(g.omittedRelationships).toBe(0);
  });

  it("carries no storage paths or evidence text, even if a row had them", () => {
    const g = buildGraph({
      viewerId: VIEWER,
      reports: reportRows,
      evidence: [{ ...evidenceRows[0], storage_path: `${R1}/secret.txt`, extracted_text: "secret" } as never],
      indicators: [],
      relationships: [],
    });
    expect(JSON.stringify(g)).not.toMatch(/secret|storage_path|extracted_text|storagePath/);
  });

  it("drops relationships whose indicators were not loaded and counts them", () => {
    const g = buildGraph({ viewerId: VIEWER, reports: reportRows, evidence: evidenceRows, indicators: indicatorRows.slice(0, 2), relationships: relationshipRows });
    expect(g.relationships.map((r) => r.id)).toEqual(["rel-exact"]);
    expect(g.omittedRelationships).toBe(2);
  });

  it("only links evidence the Analyst can see; ignores rows of reports not loaded and unknown categories", () => {
    const g = buildGraph({
      viewerId: VIEWER,
      reports: reportRows.slice(0, 1),
      evidence: evidenceRows,
      indicators: [
        { ...indicatorRows[0], evidence_file_id: "e-unknown" },
        indicatorRows[1],
        { ...indicatorRows[0], id: "weird", indicator_type: "email" },
      ],
      relationships: [],
    });
    expect(g.indicators.map((i) => i.id)).toEqual(["i1"]);
    expect(g.indicators[0].evidenceFileId).toBeNull();
    expect(g.evidence.map((e) => e.id)).toEqual([E1]);
  });
});

describe("visual classification", () => {
  it("distinguishes indicator categories and Analyst / automated states", () => {
    const byId = new Map(graph().indicators.map((i) => [i.id, indicatorClasses(i)]));
    expect(byId.get("i1")).toEqual(["indicator", "cat-url", "corroborated"]);
    expect(byId.get("i3")).toEqual(["indicator", "cat-url", "flagged"]);
    expect(byId.get("i4")).toEqual(["indicator", "cat-phone_number", "disputed"]);
    expect(byId.get("i5")).toEqual(["indicator", "cat-phone_number", "invalidated"]);
    expect(byId.get("i6")).toEqual(["indicator", "cat-company_identity", "human-reviewed"]);
  });

  it("exact vs lead edges; needs_review and disputed relationships never look valid", () => {
    const byId = new Map(graph().relationships.map((r) => [r.id, relationshipClasses(r)]));
    expect(byId.get("rel-exact")).toEqual(["relationship", "exact"]);
    expect(byId.get("rel-lead")).toEqual(["relationship", "lead"]);
    expect(byId.get("rel-review")).toEqual(["relationship", "exact", "needs-review", "disputed"]);
  });

  it("a lead or needs_review relationship is never marked corroborated / human-reviewed", () => {
    expect(relationshipClasses({ type: "similarity_lead", reviewStatus: "active", corroborationLevel: "corroborated" })).toEqual(["relationship", "lead"]);
    expect(relationshipClasses({ type: "exact_match", reviewStatus: "needs_review", corroborationLevel: "human-reviewed" })).toEqual([
      "relationship",
      "exact",
      "needs-review",
    ]);
  });

  it("edge labels: potential lead with score, needs review, exact match", () => {
    expect(relationshipLabel({ type: "similarity_lead", reviewStatus: "active", similarityScore: 0.7 })).toBe("Potential lead 0.70");
    expect(relationshipLabel({ type: "similarity_lead", reviewStatus: "needs_review", similarityScore: 0.7 })).toBe("Needs review");
    expect(relationshipLabel({ type: "exact_match", reviewStatus: "active", similarityScore: 1 })).toBe("Exact match");
    expect(POTENTIAL_LEAD_LABEL).toBe("Potential Lead — not a confirmed match.");
  });
});

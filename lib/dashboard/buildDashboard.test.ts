import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  INDICATORS_PER_LEVEL,
  RECENT_RELATIONSHIPS,
  buildDashboard,
  connectedGroups,
  isLinking,
  validateSelection,
  type DashboardIndicatorRow,
  type DashboardRelationshipRow,
  type DashboardReportRow,
} from "./buildDashboard";

const report = (id: string, created: string, analyst = "u1"): DashboardReportRow => ({
  id,
  title: `Report ${id}`,
  created_at: created,
  analyst_id: analyst,
  extraction_status: "succeeded",
  matching_status: "succeeded",
});
const rel = (id: string, a: string, b: string, over: Partial<DashboardRelationshipRow> = {}): DashboardRelationshipRow => ({
  id,
  report_a_id: a,
  report_b_id: b,
  relationship_type: "exact_match",
  shared_normalized_value: "v",
  similarity_score: 1,
  discovery_timestamp: `2026-12-0${id.length}T00:00:00Z`,
  review_status: "active",
  corroboration_level: "unverified",
  ...over,
});
const indicator = (id: string, reportId: string, level: string): DashboardIndicatorRow => ({
  id,
  report_id: reportId,
  indicator_type: "url",
  raw_value: `https://${id}.example/`,
  normalized_value: `https://${id}.example/`,
  review_status: "pending",
  corroboration_level: level,
});

describe("buildDashboard", () => {
  const reports = [report("a", "2026-12-01T00:00:00Z"), report("b", "2026-12-03T00:00:00Z"), report("c", "2026-12-02T00:00:00Z"), report("d", "2026-12-04T00:00:00Z")];

  it("lists reports newest first with their number of linked reports", () => {
    const d = buildDashboard({ viewerId: "u1", reports, indicators: [], relationships: [rel("r1", "a", "b"), rel("r2", "a", "c", { relationship_type: "similarity_lead", similarity_score: 0.9 })] });
    expect(d.reports.map((r) => `${r.id}:${r.connections}`)).toEqual(["d:0", "b:1", "c:1", "a:2"]);
  });

  it("recent relationships newest first, capped, and only between loaded reports", () => {
    const many = Array.from({ length: 15 }, (_, n) => rel(`r${n}`, "a", "b", { discovery_timestamp: `2026-12-01T00:${String(n).padStart(2, "0")}:00Z` }));
    const d = buildDashboard({ viewerId: "u1", reports, indicators: [], relationships: [...many, rel("x", "a", "zz")] });
    expect(d.recentRelationships).toHaveLength(RECENT_RELATIONSHIPS);
    expect(d.recentRelationships[0].id).toBe("r14");
    expect(d.recentRelationships.some((r) => r.id === "x")).toBe(false);
  });

  it("groups indicators by corroboration level in a fixed order with counts and capped lists", () => {
    const indicators = [
      ...Array.from({ length: INDICATORS_PER_LEVEL + 3 }, (_, n) => indicator(`u${n}`, "a", "unverified")),
      indicator("c1", "b", "corroborated"),
      indicator("h1", "b", "human-reviewed"),
      indicator("d1", "c", "disputed"),
      indicator("gone", "missing-report", "corroborated"),
    ];
    const d = buildDashboard({ viewerId: "u1", reports, indicators, relationships: [] });
    expect(d.indicatorsByLevel.map((g) => `${g.level}:${g.count}:${g.items.length}`)).toEqual([
      "corroborated:1:1",
      "human-reviewed:1:1",
      `unverified:${INDICATORS_PER_LEVEL + 3}:${INDICATORS_PER_LEVEL}`,
      "disputed:1:1",
      "invalidated:0:0",
    ]);
  });

  it("related groups follow linking relationships only", () => {
    const d = buildDashboard({
      viewerId: "u1",
      reports,
      indicators: [],
      relationships: [rel("r1", "a", "b"), rel("r2", "c", "d", { review_status: "needs_review" })],
    });
    expect(d.relatedGroups).toEqual([["b", "a"]]);
  });
});

describe("isLinking", () => {
  it("active exact matches and leads link; needs_review, disputed and invalidated do not", () => {
    expect(isLinking({ review_status: "active", corroboration_level: "unverified" })).toBe(true);
    expect(isLinking({ review_status: "active", corroboration_level: "human-reviewed" })).toBe(true);
    expect(isLinking({ review_status: "needs_review", corroboration_level: "unverified" })).toBe(false);
    expect(isLinking({ review_status: "active", corroboration_level: "disputed" })).toBe(false);
    expect(isLinking({ review_status: "active", corroboration_level: "invalidated" })).toBe(false);
  });
});

describe("validateSelection (2–10 related reports)", () => {
  const readable = new Set(["a", "b", "c", "d", "e"]);
  const links: [string, string][] = [["a", "b"], ["b", "c"], ["d", "e"]];

  it("accepts a linked set (a chain counts: each report linked to another selected one)", () => {
    expect(validateSelection(["a", "b", "c"], readable, links)).toEqual({ ok: true, reportIds: ["a", "b", "c"] });
    expect(validateSelection(["a", "b", "d", "e"], readable, links)).toMatchObject({ ok: true });
  });

  it("rejects too few, too many, unreadable and unlinked selections", () => {
    expect(validateSelection(["a"], readable, links)).toMatchObject({ ok: false, error: "Select at least 2 related reports." });
    expect(validateSelection(["a", "a"], readable, links)).toMatchObject({ ok: false });
    const eleven = Array.from({ length: 11 }, (_, n) => `r${n}`);
    expect(validateSelection(eleven, new Set(eleven), [])).toMatchObject({ ok: false, error: "Select at most 10 reports." });
    expect(validateSelection(["a", "zz"], readable, links)).toMatchObject({ ok: false, error: "One or more selected reports are not available." });
    expect(validateSelection(["a", "c"], readable, links)).toEqual({
      ok: false,
      error: "Every selected report must be connected to another selected report by an active relationship.",
      unlinked: ["a", "c"],
    });
    expect(validateSelection(["a", "b", "d"], readable, links)).toMatchObject({ ok: false, unlinked: ["d"] });
  });

  it("property: an accepted selection has 2–10 distinct reports, each linked to another selected report", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom(...ids), fc.constantFrom(...ids)), { maxLength: 20 }),
        fc.array(fc.constantFrom(...ids), { maxLength: 12 }),
        (pairs, selection) => {
          const result = validateSelection(selection, new Set(ids), pairs);
          if (!result.ok) return;
          expect(result.reportIds.length).toBeGreaterThanOrEqual(2);
          expect(result.reportIds.length).toBeLessThanOrEqual(10);
          for (const id of result.reportIds) {
            expect(pairs.some(([a, b]) => a !== b && ((a === id && result.reportIds.includes(b)) || (b === id && result.reportIds.includes(a))))).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("property: every suggested related group of ≤ 10 reports is itself a valid selection", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom(...ids), fc.constantFrom(...ids)), { maxLength: 12 }), (pairs) => {
        for (const group of connectedGroups(ids, pairs)) {
          expect(validateSelection(group, new Set(ids), pairs).ok).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });
});

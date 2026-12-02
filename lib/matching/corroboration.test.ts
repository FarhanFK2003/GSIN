import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";
import { explainCorroboration } from "./corroborationView";

vi.mock("server-only", () => ({}));

const { recalculateCorroboration, withExactMatchNeighbours } = await import("./corroboration");
const { runMatching, reevaluateIndicatorRelationships } = await import("./matchingEngine");

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const R1 = "10000000-0000-4000-8000-000000000001";
const R2 = "20000000-0000-4000-8000-000000000002";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("recalculateCorroboration", () => {
  it("recalculates each indicator once, in a stable order, and tallies outcomes", async () => {
    const admin = fakeAdmin({
      rpc: {
        recalculate_indicator_corroboration: (a) => ({
          data: { status: a.p_indicator_id === uid(1) ? "corroborated" : a.p_indicator_id === uid(2) ? "downgraded" : "unchanged" },
        }),
      },
    });
    expect(await recalculateCorroboration(admin.client, [uid(3), uid(1), uid(2), uid(1)])).toEqual({
      checked: 3,
      corroborated: 1,
      downgraded: 1,
      errors: 0,
    });
    expect(admin.rpcCalls("recalculate_indicator_corroboration").map((a) => a.p_indicator_id)).toEqual([uid(1), uid(2), uid(3)]);
  });

  it("counts failures without throwing", async () => {
    const admin = fakeAdmin({ rpc: { recalculate_indicator_corroboration: () => ({ error: { message: "deadlock" } }) } });
    expect(await recalculateCorroboration(admin.client, [uid(1)])).toMatchObject({ errors: 1 });
  });
});

describe("withExactMatchNeighbours", () => {
  it("adds exact-match counterparts and ignores non-UUID ids", async () => {
    const admin = fakeAdmin({ select: () => ({ data: [{ indicator_a_id: uid(1), indicator_b_id: uid(9) }] }) });
    expect((await withExactMatchNeighbours(admin.client, [uid(1), "bad)"])).sort()).toEqual([uid(1), uid(9)]);
    const filters = (admin.calls.find((c) => c.kind === "select")!.args as { filters: unknown[] }).filters;
    expect(filters).toContainEqual(["eq", "relationship_type", "exact_match"]);
  });
});

describe("recalculation is triggered by matching and re-evaluation", () => {
  it("runMatching recalculates both sides of every proposal and a failure marks matching failed", async () => {
    const own = { id: uid(1), report_id: R2, indicator_type: "url", normalized_value: "https://novatrade.com/" };
    const peer = { id: uid(2), report_id: R1, indicator_type: "url", normalized_value: "https://novatrade.com/" };
    const admin = fakeAdmin({
      select: (_t, q) =>
        q.columns === "id" ? { data: [] } : { data: q.filters.some(([op]) => op === "neq") ? [peer] : [own] },
      rpc: {
        record_relationship: () => ({ data: { status: "created" } }),
        recalculate_indicator_corroboration: (a) => (a.p_indicator_id === uid(2) ? { error: { message: "x" } } : { data: { status: "corroborated" } }),
      },
    });
    const summary = await runMatching(admin.client, R2);
    expect(admin.rpcCalls("recalculate_indicator_corroboration").map((a) => a.p_indicator_id)).toEqual([uid(1), uid(2)]);
    expect(summary).toMatchObject({ corroborationChecked: 2, corroborationErrors: 1, errors: 1 });
  });

  it("re-evaluation recalculates the indicator and every counterpart", async () => {
    const admin = fakeAdmin({
      select: (table, q) =>
        table === "relationships"
          ? { data: [{ id: "r", indicator_a_id: uid(2), indicator_b_id: uid(1), relationship_type: "exact_match", similarity_algorithm: null }] }
          : q.columns === "id, normalized_value"
            ? { data: [{ id: uid(2), normalized_value: "v" }, { id: uid(1), normalized_value: null }] }
            : { data: [] },
      rpc: { reevaluate_relationship: () => ({ data: { status: "needs_review" } }) },
    });
    await reevaluateIndicatorRelationships(admin.client, uid(1), null);
    expect(admin.rpcCalls("recalculate_indicator_corroboration").map((a) => a.p_indicator_id)).toEqual([uid(1), uid(2)]);
  });
});

describe("explainCorroboration (UI explanation)", () => {
  const x = { id: "x", normalized_value: "v", evidence_file_id: "f1", corroboration_level: "corroborated" };
  const rel = (id: string, other: string, over: Record<string, string> = {}) => ({
    id,
    indicator_a_id: "x",
    indicator_b_id: other,
    relationship_type: "exact_match" as const,
    shared_normalized_value: "v",
    review_status: "active",
    corroboration_level: "unverified",
    ...over,
  });
  it("counts independent eligible supporters and lists exclusion reasons; leads and needs_review never count", () => {
    const supporters = [
      { id: "y1", normalized_value: "v", evidence_file_id: "f2", corroboration_level: "unverified" },
      { id: "y2", normalized_value: "v", evidence_file_id: "f3", corroboration_level: "unverified" },
      { id: "y3", normalized_value: "v", evidence_file_id: null, corroboration_level: "unverified" },
      { id: "y4", normalized_value: "v", evidence_file_id: "f4", corroboration_level: "unverified" },
      { id: "y5", normalized_value: "v", evidence_file_id: "f5", corroboration_level: "unverified" },
    ];
    const view = explainCorroboration(
      [x],
      supporters,
      [
        rel("r1", "y1"),
        rel("r2", "y2"),
        rel("r3", "y3"),
        rel("r4", "y4", { review_status: "needs_review" }),
        { ...rel("r5", "y5"), relationship_type: "similarity_lead" as const },
      ],
      [
        { indicator_id: "x", supporting_indicator_id: "y1", is_independent: true, independence_failure_reason: null },
        { indicator_id: "x", supporting_indicator_id: "y2", is_independent: false, independence_failure_reason: "same_analyst" },
        { indicator_id: "x", supporting_indicator_id: "y4", is_independent: true, independence_failure_reason: null },
        { indicator_id: "x", supporting_indicator_id: "y5", is_independent: true, independence_failure_reason: null },
      ],
    ).get("x");
    expect(view).toEqual({ independentSources: 1, excluded: ["same_analyst", "no_evidence_file"] });
  });
});

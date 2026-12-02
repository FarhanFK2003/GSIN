import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const A = "a1300000-0000-4000-8000-000000000001";
const B = "a1300000-0000-4000-8000-000000000002";
const C = "a1300000-0000-4000-8000-000000000003";
const D = "a1300000-0000-4000-8000-000000000004";

const state = {
  user: { id: "u1" } as { id: string } | null,
  readable: [A, B, C] as string[],
  relationships: [] as { report_a_id: string; report_b_id: string; review_status: string; corroboration_level: string }[],
  queries: [] as { table: string; filters: unknown[] }[],
  adminCreated: 0,
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: (table: string) => ({
      select: () => {
        const filters: unknown[] = [];
        state.queries.push({ table, filters });
        const run = () => {
          if (table === "scam_reports") {
            const ids = filters[0] as [string, string, string[]];
            return { data: state.readable.filter((id) => ids[2].includes(id)).map((id) => ({ id })), error: null };
          }
          return { data: state.relationships, error: null };
        };
        const chain = {
          in: (c: string, v: string[]) => (filters.push(["in", c, v]), chain),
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
    throw new Error("no service-role client for a selection check");
  }),
}));

const { requestInvestigationReport } = await import("./actions");
const { GENERATION_NOT_AVAILABLE } = await import("@/lib/dashboard/buildDashboard");

const link = (a: string, b: string, over: Record<string, string> = {}) => ({ report_a_id: a, report_b_id: b, review_status: "active", corroboration_level: "unverified", ...over });

beforeEach(() => {
  Object.assign(state, { user: { id: "u1" }, readable: [A, B, C], relationships: [link(A, B), link(B, C)], queries: [], adminCreated: 0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("requestInvestigationReport", () => {
  it("a valid related selection is accepted by the server and answered with 'not available yet' (Task 14 seam)", async () => {
    expect(await requestInvestigationReport([A, B, C])).toEqual({ ok: false, error: GENERATION_NOT_AVAILABLE, notAvailable: true });
    expect(state.adminCreated).toBe(0);
    const rel = state.queries.find((q) => q.table === "relationships")!;
    expect(rel.filters).toEqual([["in", "report_a_id", [A, B, C]], ["in", "report_b_id", [A, B, C]]]);
  });

  it("re-checks the relatedness rule on the server (client checks are not trusted)", async () => {
    state.relationships = [link(A, B)];
    expect(await requestInvestigationReport([A, B, C])).toMatchObject({ ok: false, unlinked: [C] });
    state.relationships = [link(A, B, { review_status: "needs_review" })];
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: false, unlinked: [A, B] });
    state.relationships = [link(A, B, { corroboration_level: "invalidated" })];
    expect(await requestInvestigationReport([A, B])).toMatchObject({ ok: false, unlinked: [A, B] });
  });

  it("rejects reports the Analyst cannot read", async () => {
    expect(await requestInvestigationReport([A, D])).toEqual({ ok: false, error: "One or more selected reports are not available." });
  });

  it("requires a signed-in Analyst", async () => {
    state.user = null;
    expect(await requestInvestigationReport([A, B])).toEqual({ ok: false, error: "Your session has expired. Sign in again." });
    expect(state.queries).toEqual([]);
  });

  it("validates input shape and size before touching the database", async () => {
    expect(await requestInvestigationReport("x")).toEqual({ ok: false, error: "Invalid report selection." });
    expect(await requestInvestigationReport([A, "not-a-uuid"])).toEqual({ ok: false, error: "Invalid report selection." });
    expect(await requestInvestigationReport([A])).toMatchObject({ ok: false, error: "Select at least 2 related reports." });
    expect(await requestInvestigationReport([A, A])).toMatchObject({ ok: false, error: "Select at least 2 related reports." });
    const eleven = Array.from({ length: 11 }, (_, n) => `a1300000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`);
    expect(await requestInvestigationReport(eleven)).toMatchObject({ ok: false, error: "Select at most 10 reports." });
    expect(state.queries).toEqual([]);
  });
});

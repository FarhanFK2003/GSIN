import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const AUTHOR = "11111111-1111-4111-8111-111111111111";
const OTHER_AUTHOR = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const REPORT_A = "a8000000-0000-4000-8000-0000000000a8";
const REPORT_B = "b8000000-0000-4000-8000-0000000000b8";
const INDICATOR = "c8000000-0000-4000-8000-0000000000c8";
const PEER = "d8000000-0000-4000-8000-0000000000d8";
const REL = "e8000000-0000-4000-8000-0000000000e8";

const owners: Record<string, string> = { [REPORT_A]: AUTHOR, [REPORT_B]: OTHER_AUTHOR };
const state = {
  user: { id: AUTHOR } as { id: string } | null,
  admin: null as ReturnType<typeof fakeAdmin> | null,
  adminCreated: 0,
};

// RLS-scoped server client: indicators / relationships / scam_reports lookups.
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: (table: string) => ({
      select: () => ({
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => {
            if (table === "indicators") return { data: id === INDICATOR ? { report_id: REPORT_A } : null, error: null };
            if (table === "relationships") return { data: id === REL ? { report_a_id: REPORT_A, report_b_id: REPORT_B } : null, error: null };
            return { data: owners[id] ? { analyst_id: owners[id] } : null, error: null };
          },
        }),
        in: async (_c: string, ids: string[]) => ({ data: ids.map((id) => ({ analyst_id: owners[id] })), error: null }),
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

const { reviewCorroboration } = await import("./actions");

function admin(result: Record<string, unknown> | { error: string }) {
  return fakeAdmin({
    rpc: {
      review_corroboration: () => ("error" in result ? { error: { message: result.error as string } } : { data: result }),
    },
    select: () => ({ data: [{ indicator_a_id: PEER, indicator_b_id: INDICATOR }] }),
  });
}

beforeEach(() => {
  Object.assign(state, {
    user: { id: AUTHOR },
    adminCreated: 0,
    admin: admin({ status: "updated", corroboration_level: "human-reviewed", affected_indicator_ids: [INDICATOR] }),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("reviewCorroboration", () => {
  it("confirms as the getUser() analyst (author), then recalculates the indicator and its exact-match neighbours", async () => {
    expect(await reviewCorroboration({ targetType: "indicator", targetId: INDICATOR, decision: "human-reviewed" })).toEqual({
      ok: true,
      corroborationLevel: "human-reviewed",
    });
    expect(state.admin!.rpcCalls("review_corroboration")).toEqual([
      { p_target_table: "indicators", p_target_id: INDICATOR, p_analyst_id: AUTHOR, p_decision: "human-reviewed" },
    ]);
    expect(state.admin!.rpcCalls("recalculate_indicator_corroboration").map((a) => a.p_indicator_id).sort()).toEqual([INDICATOR, PEER].sort());
  });

  it("an author of either report may review a relationship", async () => {
    state.user = { id: OTHER_AUTHOR };
    state.admin = admin({ status: "updated", corroboration_level: "disputed", affected_indicator_ids: [PEER, INDICATOR] });
    expect(await reviewCorroboration({ targetType: "relationship", targetId: REL, decision: "disputed" })).toEqual({
      ok: true,
      corroborationLevel: "disputed",
    });
    expect(state.admin.rpcCalls("review_corroboration")[0]).toMatchObject({ p_target_table: "relationships", p_analyst_id: OTHER_AUTHOR });
  });

  it("refuses an analyst who authored none of the involved reports, before any service-role use", async () => {
    state.user = { id: STRANGER };
    for (const [targetType, targetId] of [["indicator", INDICATOR], ["relationship", REL]] as const) {
      expect(await reviewCorroboration({ targetType, targetId, decision: "human-reviewed" })).toEqual({
        ok: false,
        error: "Only an author of the involved report can review this.",
      });
    }
    expect(state.adminCreated).toBe(0);
  });

  it("refuses unknown targets before any service-role use", async () => {
    expect(await reviewCorroboration({ targetType: "relationship", targetId: PEER, decision: "disputed" })).toMatchObject({ ok: false });
    expect(state.adminCreated).toBe(0);
  });

  it("refuses unauthenticated callers before any service-role use", async () => {
    state.user = null;
    expect(await reviewCorroboration({ targetType: "indicator", targetId: INDICATOR, decision: "human-reviewed" })).toEqual({
      ok: false,
      error: "Your session has expired. Sign in again.",
    });
    expect(state.adminCreated).toBe(0);
  });

  it("rejects decisions the browser must not set (e.g. corroborated) and malformed ids", async () => {
    expect(await reviewCorroboration({ targetType: "indicator", targetId: INDICATOR, decision: "corroborated" })).toEqual({
      ok: false,
      error: "Invalid review request.",
    });
    expect(await reviewCorroboration({ targetType: "indicator", targetId: "x", decision: "disputed" })).toMatchObject({ ok: false });
    expect(await reviewCorroboration({ targetType: "report", targetId: INDICATOR, decision: "disputed" })).toMatchObject({ ok: false });
    expect(state.adminCreated).toBe(0);
  });

  it("maps the database's own authorization refusal to forbidden", async () => {
    state.admin = admin({ error: "review_forbidden: only an author of the involved report may review" });
    expect(await reviewCorroboration({ targetType: "indicator", targetId: INDICATOR, decision: "disputed" })).toEqual({
      ok: false,
      error: "Only an author of the involved report can review this.",
    });
  });

  it("explains transitions outside the table and does not recalculate", async () => {
    state.admin = admin({ status: "not_allowed", corroboration_level: "disputed" });
    const result = await reviewCorroboration({ targetType: "indicator", targetId: INDICATOR, decision: "human-reviewed" });
    expect(result).toMatchObject({ ok: false });
    expect(state.admin.rpcCalls("recalculate_indicator_corroboration")).toEqual([]);
  });

  it("an unchanged decision is a no-op", async () => {
    state.admin = admin({ status: "unchanged", corroboration_level: "disputed", affected_indicator_ids: [INDICATOR] });
    expect(await reviewCorroboration({ targetType: "indicator", targetId: INDICATOR, decision: "disputed" })).toEqual({
      ok: true,
      corroborationLevel: "disputed",
    });
    expect(state.admin.rpcCalls("recalculate_indicator_corroboration")).toEqual([]);
  });
});

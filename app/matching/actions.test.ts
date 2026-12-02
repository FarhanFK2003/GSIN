import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REPORT = "a7000000-0000-4000-8000-0000000000a7";
const OTHER_REPORT = "b7000000-0000-4000-8000-0000000000b7";

const state = {
  user: { id: OWNER } as { id: string } | null,
  reportOwner: OWNER as string | null,
  admin: null as ReturnType<typeof fakeAdmin> | null,
  adminCreated: 0,
  ownerChecks: [] as string[],
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: () => ({
      select: () => ({
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => {
            state.ownerChecks.push(id);
            return { data: state.reportOwner ? { analyst_id: state.reportOwner } : null, error: null };
          },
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

const { retryMatching } = await import("./actions");

function adminWithPair(recordStatus: string) {
  return fakeAdmin({
    select: (_t, q) =>
      q.filters.some(([op]) => op === "neq")
        ? { data: [{ id: "c0000000-0000-4000-8000-00000000000c", report_id: OTHER_REPORT, indicator_type: "url", normalized_value: "https://novatrade.com/" }] }
        : { data: [{ id: "d0000000-0000-4000-8000-00000000000d", report_id: REPORT, indicator_type: "url", normalized_value: "https://novatrade.com/" }] },
    rpc: { record_relationship: () => ({ data: { status: recordStatus } }) },
  });
}

beforeEach(() => {
  Object.assign(state, { user: { id: OWNER }, reportOwner: OWNER, adminCreated: 0, ownerChecks: [], admin: adminWithPair("created") });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("retryMatching", () => {
  it("runs matching for the report owner and reports what happened", async () => {
    expect(await retryMatching(REPORT)).toEqual({ ok: true, message: "Matching finished: 1 new." });
    expect(state.ownerChecks).toEqual([REPORT]);
    expect(state.admin!.rpcCalls("record_relationship")).toHaveLength(1);
    expect(state.admin!.updates.at(-1)!.values).toMatchObject({ matching_status: "succeeded" });
  });

  it("is idempotent: a repeat reports existing relationships, creating none", async () => {
    state.admin = adminWithPair("exists");
    expect(await retryMatching(REPORT)).toEqual({ ok: true, message: "Matching finished: 1 already recorded." });
  });

  it("says when nothing was found", async () => {
    state.admin = fakeAdmin({ select: () => ({ data: [] }) });
    expect(await retryMatching(REPORT)).toEqual({ ok: true, message: "Matching finished. No connections to other reports were found." });
  });

  it("refuses non-owners and unknown reports before any service-role use", async () => {
    state.reportOwner = OTHER;
    expect(await retryMatching(REPORT)).toEqual({ ok: false, error: "Only the report author can retry matching." });
    state.reportOwner = null;
    expect(await retryMatching(REPORT)).toEqual({ ok: false, error: "Only the report author can retry matching." });
    expect(state.adminCreated).toBe(0);
  });

  it("refuses unauthenticated callers before any service-role use", async () => {
    state.user = null;
    expect(await retryMatching(REPORT)).toEqual({ ok: false, error: "Your session has expired. Sign in again." });
    expect(state.adminCreated).toBe(0);
    expect(state.ownerChecks).toEqual([]);
  });

  it("validates the report id", async () => {
    expect(await retryMatching("not-a-uuid")).toEqual({ ok: false, error: "Invalid report reference." });
    expect(state.adminCreated).toBe(0);
  });

  it("surfaces a matching failure with retry guidance and records it", async () => {
    state.admin = fakeAdmin({ select: () => ({ error: { message: "timeout" } }) });
    expect(await retryMatching(REPORT)).toEqual({ ok: false, error: "Matching could not be completed. Use Retry Matching to run it again." });
    expect(state.admin.updates.at(-1)!.values).toMatchObject({ matching_status: "failed" });
  });
});

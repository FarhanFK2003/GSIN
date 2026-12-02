import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const { normalizeIndicatorById, normalizePendingIndicators } = await import("./normalizationService");

const REPORT = "a6000000-0000-4000-8000-0000000000a6";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("normalizePendingIndicators", () => {
  it("normalizes each pending indicator through the guarded function, passing the raw value it normalized", async () => {
    const admin = fakeAdmin({
      select: () => ({
        data: [
          { id: "i-url", indicator_type: "url", raw_value: "HTTPS://NovaTrade-Capital.com/invest?utm_source=x" },
          { id: "i-phone", indicator_type: "phone_number", raw_value: "+1 555 0147" },
          { id: "i-social", indicator_type: "social_media_account", raw_value: "@NovaTradeCapital" },
        ],
      }),
      rpc: {
        apply_indicator_normalization: (args) => ({ data: { status: args.p_normalized_value === null ? "flagged" : "normalized" } }),
      },
    });

    const summary = await normalizePendingIndicators(admin.client, REPORT);

    expect(summary).toEqual({ normalized: 2, flagged: 1, unchanged: 0, stale: 0, errors: 0 });
    expect(admin.rpcCalls("apply_indicator_normalization")).toEqual([
      {
        p_indicator_id: "i-url",
        p_expected_raw_value: "HTTPS://NovaTrade-Capital.com/invest?utm_source=x",
        p_normalized_value: "https://novatrade-capital.com/invest",
        p_rule: "url_canonicalization_v1",
      },
      {
        p_indicator_id: "i-phone",
        p_expected_raw_value: "+1 555 0147",
        p_normalized_value: null, // unparseable → stored NULL + flagged by the database function
        p_rule: "phone_e164_libphonenumber_v1",
      },
      {
        p_indicator_id: "i-social",
        p_expected_raw_value: "@NovaTradeCapital",
        p_normalized_value: "novatradecapital",
        p_rule: "social_handle_casefold_v1",
      },
    ]);
    const select = admin.calls.find((c) => c.kind === "select")!.args as { filters: unknown[] };
    expect(select.filters).toEqual([
      ["eq", "report_id", REPORT],
      ["eq", "normalization_rule", "pending_normalization"],
    ]);
  });

  it("counts stale results (a correction landed meanwhile) and errors without throwing", async () => {
    let n = 0;
    const admin = fakeAdmin({
      select: () => ({
        data: [
          { id: "a", indicator_type: "company_identity", raw_value: "X Corp" },
          { id: "b", indicator_type: "company_identity", raw_value: "Y Corp" },
          { id: "c", indicator_type: "not_a_type", raw_value: "?" },
        ],
      }),
      rpc: {
        apply_indicator_normalization: () => (++n === 1 ? { data: { status: "stale" } } : { error: { message: "db down" } }),
      },
    });
    expect(await normalizePendingIndicators(admin.client, REPORT)).toEqual({ normalized: 0, flagged: 0, unchanged: 0, stale: 1, errors: 2 });
  });

  it("is a no-op when nothing is pending (idempotent re-runs)", async () => {
    const admin = fakeAdmin({ select: () => ({ data: [] }) });
    expect(await normalizePendingIndicators(admin.client, REPORT)).toEqual({ normalized: 0, flagged: 0, unchanged: 0, stale: 0, errors: 0 });
    expect(admin.rpcCalls("apply_indicator_normalization")).toEqual([]);
  });
});

describe("normalizeIndicatorById", () => {
  it("normalizes the corrected value of one indicator", async () => {
    const admin = fakeAdmin({
      select: () => ({ data: { id: "i1", indicator_type: "phone_number", raw_value: "+1 202 555 0147" } }),
      rpc: { apply_indicator_normalization: () => ({ data: { status: "normalized" } }) },
    });
    expect(await normalizeIndicatorById(admin.client, "i1")).toBe("normalized");
    expect(admin.rpcCalls("apply_indicator_normalization")[0]).toMatchObject({
      p_expected_raw_value: "+1 202 555 0147",
      p_normalized_value: "+12025550147",
      p_rule: "phone_e164_libphonenumber_v1",
    });
  });

  it("reports not_found without calling the function", async () => {
    const admin = fakeAdmin({ select: () => ({ data: null }) });
    expect(await normalizeIndicatorById(admin.client, "missing")).toBe("not_found");
    expect(admin.rpcCalls("apply_indicator_normalization")).toEqual([]);
  });
});

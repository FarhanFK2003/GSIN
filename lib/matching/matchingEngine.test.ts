// Integration-style tests of the matching engine against an in-memory stand-in for the
// database. The stand-in mirrors record_relationship / reevaluate_relationship closely
// enough to exercise the engine's control flow; the real SQL functions are verified
// against PostgreSQL in supabase/verify/task7_matching.sql and the races in verify-db.mjs.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const { runMatching, runMatchingAndRecordStatus, reevaluateIndicatorRelationships, leadStillSimilar, MATCHING_FAILED_MESSAGE } =
  await import("./matchingEngine");

const R1 = "10000000-0000-4000-8000-000000000001";
const R2 = "20000000-0000-4000-8000-000000000002";
const R3 = "30000000-0000-4000-8000-000000000003";
const ANALYST = "aaaaaaaa-0000-4000-8000-00000000000a";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Ind { id: string; report_id: string; indicator_type: string; normalized_value: string | null; normalization_rule: string; corroboration_level?: string }
interface Rel {
  id: string; report_a_id: string; report_b_id: string; indicator_a_id: string; indicator_b_id: string;
  relationship_type: "exact_match" | "similarity_lead"; shared_normalized_value: string; similarity_score: number;
  normalization_rule: string; similarity_algorithm: string | null; review_status: string; corroboration_level: string;
}

function db(indicators: Ind[]) {
  const rels: Rel[] = [];
  const audit: { action_type: string; analyst_id: string | null; target_id: string }[] = [];
  let relSeq = 0;
  const matches = (row: Record<string, unknown>, filters: [string, string, unknown][]) =>
    filters.every(([op, col, v]) => {
      if (op === "eq") return row[col] === v;
      if (op === "neq") return row[col] !== v;
      if (op === "in") return (v as unknown[]).includes(row[col]);
      if (op === "not.is") return row[col] !== null;
      if (op === "like") return typeof row[col] === "string" && (row[col] as string).includes(String(v).replaceAll("%", ""));
      if (op === "or") {
        return String(v).split(",").some((clause) => {
          const [c, , value] = clause.split(".");
          return row[c] === value;
        });
      }
      throw new Error(`unsupported filter ${op}`);
    });

  const admin = fakeAdmin({
    select: (table, query) => {
      const rows = table === "indicators" ? indicators : table === "relationships" ? rels : [];
      return { data: (rows as unknown as Record<string, unknown>[]).filter((r) => matches(r, query.filters)) };
    },
    rpc: {
      record_relationship: (a) => {
        const x = indicators.find((i) => i.id === a.p_indicator_x);
        const y = indicators.find((i) => i.id === a.p_indicator_y);
        const reject = (reason: string) => ({ data: { status: "rejected", reason } });
        if (!x || !y) return reject("indicator_not_found");
        if (x.report_id !== a.p_report_x || y.report_id !== a.p_report_y) return reject("ownership_mismatch");
        if (x.report_id === y.report_id) return reject("same_report");
        if (x.indicator_type !== y.indicator_type) return reject("type_mismatch");
        if (x.normalized_value === null || y.normalized_value === null) return reject("not_normalized");
        if (a.p_type === "exact_match" && x.normalized_value !== y.normalized_value) return reject("value_mismatch");
        const [ia, ib] = x.report_id < y.report_id ? [x, y] : [y, x];
        const existing = rels.find((r) => r.indicator_a_id === ia.id && r.indicator_b_id === ib.id);
        if (!existing) {
          const rel: Rel = {
            id: `rel-${++relSeq}`, report_a_id: ia.report_id, report_b_id: ib.report_id, indicator_a_id: ia.id, indicator_b_id: ib.id,
            relationship_type: a.p_type as Rel["relationship_type"], shared_normalized_value: ia.normalized_value!,
            similarity_score: a.p_similarity_score as number, normalization_rule: ia.normalization_rule,
            similarity_algorithm: a.p_similarity_algorithm as string | null, review_status: "active", corroboration_level: "unverified",
          };
          rels.push(rel);
          return { data: { status: "created", relationship_id: rel.id } };
        }
        const same = existing.relationship_type === a.p_type && existing.shared_normalized_value === ia.normalized_value &&
          existing.similarity_score === a.p_similarity_score;
        if (same && existing.review_status === "needs_review") {
          existing.review_status = "active";
          audit.push({ action_type: "relationship_reactivated", analyst_id: null, target_id: existing.id });
          return { data: { status: "reactivated" } };
        }
        return { data: { status: same ? "exists" : "conflict" } };
      },
      reevaluate_relationship: (a) => {
        const rel = rels.find((r) => r.id === a.p_relationship_id)!;
        const ia = indicators.find((i) => i.id === rel.indicator_a_id)!;
        const ib = indicators.find((i) => i.id === rel.indicator_b_id)!;
        if (ia.normalized_value !== a.p_value_a || ib.normalized_value !== a.p_value_b) return { data: { status: "changed" } };
        const valid = rel.relationship_type === "exact_match"
          ? ia.normalized_value !== null && ia.normalized_value === ib.normalized_value && ia.normalized_value === rel.shared_normalized_value
          : ia.normalized_value === rel.shared_normalized_value && ib.normalized_value !== null && ia.normalized_value !== ib.normalized_value && a.p_lead_similar === true;
        if (!valid && rel.review_status === "active") {
          rel.review_status = "needs_review";
          audit.push({ action_type: "relationship_needs_review", analyst_id: a.p_actor as string | null, target_id: rel.id });
          return { data: { status: "needs_review", corroboration_recheck_required: rel.corroboration_level !== "unverified" } };
        }
        if (valid && rel.review_status === "needs_review") {
          rel.review_status = "active";
          audit.push({ action_type: "relationship_reactivated", analyst_id: a.p_actor as string | null, target_id: rel.id });
          return { data: { status: "reactivated" } };
        }
        return { data: { status: "unchanged" } };
      },
    },
  });
  return { admin, rels, audit };
}

const URL_RULE = "url_canonicalization_v1";
let n = 0;
const mk = (report: string, type: string, value: string | null, rule = URL_RULE): Ind => ({
  id: uid(++n), report_id: report, indicator_type: type, normalized_value: value, normalization_rule: rule,
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("runMatching", () => {
  it("records exact matches and URL leads with full provenance, nothing for unrelated values", async () => {
    const own = [mk(R2, "url", "https://novatrade.com/invest"), mk(R2, "phone_number", "+12025550147", "phone_e164_libphonenumber_v1"), mk(R2, "url", "https://unrelated-site.com/")];
    const others = [
      mk(R1, "url", "https://novatrade.com/invest"),
      mk(R3, "url", "https://www.novatrade.net/invest"),
      mk(R1, "phone_number", "+12025550147", "phone_e164_libphonenumber_v1"),
      mk(R3, "phone_number", "+12025550148", "phone_e164_libphonenumber_v1"),
      mk(R1, "social_media_account", "https://novatrade.com/invest", "social_handle_casefold_v1"),
    ];
    const { admin, rels } = db([...own, ...others]);

    const summary = await runMatching(admin.client, R2);

    expect(summary).toMatchObject({ proposed: 3, created: 3, rejected: 0, errors: 0 });
    const exactUrl = rels.find((r) => r.relationship_type === "exact_match" && r.shared_normalized_value.startsWith("https"))!;
    expect(exactUrl).toMatchObject({ report_a_id: R1, report_b_id: R2, indicator_a_id: others[0].id, indicator_b_id: own[0].id, similarity_score: 1, similarity_algorithm: null, normalization_rule: URL_RULE, review_status: "active" });
    const lead = rels.find((r) => r.relationship_type === "similarity_lead")!;
    expect(lead).toMatchObject({ report_a_id: R2, report_b_id: R3, similarity_score: 0.7, similarity_algorithm: "url_tld_subdomain_v1", shared_normalized_value: "https://novatrade.com/invest" });
    expect(rels.find((r) => r.shared_normalized_value === "+12025550147")).toMatchObject({ relationship_type: "exact_match", normalization_rule: "phone_e164_libphonenumber_v1" });
    expect(rels.every((r) => r.report_a_id !== r.report_b_id)).toBe(true);
  });

  it("only lists the report's normalized indicators and excludes the report itself from candidates", async () => {
    const { admin } = db([mk(R1, "url", "https://novatrade.com/")]);
    await runMatching(admin.client, R1);
    const selects = admin.calls.filter((c) => c.kind === "select").map((c) => (c.args as { filters: unknown[] }).filters);
    expect(selects[0]).toEqual([["eq", "report_id", R1], ["not.is", "normalized_value", null]]);
    expect(selects[1]).toEqual([["eq", "report_id", R1], ["eq", "corroboration_level", "corroborated"]]); // Task 8 recalculation set
    for (const filters of selects.slice(2)) expect(filters).toContainEqual(["neq", "report_id", R1]);
  });

  it("excludes NULL (unparseable / pending) values and same-report pairs", async () => {
    const { admin, rels } = db([
      mk(R1, "phone_number", null), mk(R2, "phone_number", null),
      mk(R1, "url", "https://same.example/"), mk(R1, "url", "https://same.example/"),
    ]);
    expect(await runMatching(admin.client, R1)).toMatchObject({ proposed: 0, created: 0 });
    expect(rels).toEqual([]);
    expect(admin.rpcCalls("record_relationship")).toEqual([]);
  });

  it("flagged (low-confidence) indicators with a normalized value still participate (design)", async () => {
    // review_status is not part of eligibility: only normalized_value is.
    const { admin, rels } = db([mk(R1, "social_media_account", "nova", "social_handle_casefold_v1"), mk(R2, "social_media_account", "nova", "social_handle_casefold_v1")]);
    await runMatching(admin.client, R2);
    expect(rels).toHaveLength(1);
  });

  it("is idempotent: repeated runs create nothing new, from either side", async () => {
    const { admin, rels } = db([mk(R1, "url", "https://novatrade.com/"), mk(R2, "url", "https://novatrade.com/"), mk(R2, "url", "https://novatrade.net/")]);
    await runMatching(admin.client, R2);
    const first = rels.length;
    expect(await runMatching(admin.client, R2)).toMatchObject({ created: 0, existing: first });
    expect(await runMatching(admin.client, R1)).toMatchObject({ created: 0, existing: 2 });
    expect(rels).toHaveLength(first);
  });

  it("discards and logs pairs the database rejects (ownership validation)", async () => {
    const a = mk(R1, "url", "https://novatrade.com/");
    const b = mk(R2, "url", "https://novatrade.com/");
    const { admin, rels } = db([a, b]);
    // The indicator moved between the listing and the insert: the database re-reads report_id.
    const original = admin.client.rpc.bind(admin.client);
    (admin.client as unknown as { rpc: unknown }).rpc = async (name: string, args: Record<string, unknown>) => {
      if (name === "record_relationship") a.report_id = R3;
      return original(name, args);
    };
    expect(await runMatching(admin.client, R2)).toMatchObject({ proposed: 1, created: 0, rejected: 1 });
    expect(rels).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith("relationship rejected by validation", expect.objectContaining({ reason: "ownership_mismatch" }));
  });

  it("counts per-pair database errors without throwing", async () => {
    const admin = fakeAdmin({
      select: (_t, q) => ({ data: q.filters.some(([op]) => op === "neq") ? [{ id: uid(2), report_id: R1, indicator_type: "url", normalized_value: "https://x.example/" }] : [{ id: uid(1), report_id: R2, indicator_type: "url", normalized_value: "https://x.example/" }] }),
      rpc: { record_relationship: () => ({ error: { message: "boom" } }) },
    });
    expect(await runMatching(admin.client, R2)).toMatchObject({ proposed: 1, errors: 1 });
  });
});

describe("runMatchingAndRecordStatus", () => {
  it("records succeeded on success", async () => {
    const { admin } = db([mk(R1, "url", "https://novatrade.com/")]);
    expect(await runMatchingAndRecordStatus(admin.client, R1)).toMatchObject({ status: "succeeded" });
    expect(admin.updates.at(-1)!.values).toMatchObject({ matching_status: "succeeded", matching_error: null });
  });

  it("records failed (and never throws) when indicators cannot be listed; touches nothing else", async () => {
    const admin = fakeAdmin({ select: () => ({ error: { message: "connection reset" } }) });
    expect(await runMatchingAndRecordStatus(admin.client, R1)).toEqual({ status: "failed", error: MATCHING_FAILED_MESSAGE });
    expect(admin.calls.filter((c) => c.kind === "update")).toHaveLength(1);
    expect(admin.calls.find((c) => c.kind === "update")).toMatchObject({ name: "scam_reports", args: { values: { matching_status: "failed", matching_error: MATCHING_FAILED_MESSAGE } } });
  });

  it("does not throw even if the status update itself fails", async () => {
    const admin = fakeAdmin({ select: () => ({ data: [] }), updateError: () => "db down" });
    expect(await runMatchingAndRecordStatus(admin.client, R1)).toMatchObject({ status: "succeeded" });
  });
});

describe("reevaluateIndicatorRelationships", () => {
  async function related() {
    const a = mk(R1, "url", "https://novatrade.com/");
    const b = mk(R2, "url", "https://novatrade.com/");
    const c = mk(R3, "url", "https://www.novatrade.com/");
    const env = db([a, b, c]);
    await runMatching(env.admin.client, R2);
    await runMatching(env.admin.client, R3);
    return { a, b, c, ...env };
  }

  it("moves relationships that no longer satisfy their rule to needs_review, audited with the actor", async () => {
    const { a, b, rels, audit, admin } = await related();
    expect(rels).toHaveLength(3); // a–b exact, a–c lead, b–c lead
    b.normalized_value = "https://something-else.org/";
    const summary = await reevaluateIndicatorRelationships(admin.client, b.id, ANALYST);
    expect(summary).toMatchObject({ checked: 2, needsReview: 2, errors: 0 });
    expect(rels.filter((r) => r.indicator_a_id === b.id || r.indicator_b_id === b.id).every((r) => r.review_status === "needs_review")).toBe(true);
    expect(rels.find((r) => r.indicator_a_id === a.id && r.relationship_type === "similarity_lead")!.review_status).toBe("active");
    expect(audit.every((e) => e.analyst_id === ANALYST && e.action_type === "relationship_needs_review")).toBe(true);
  });

  it("a NULL value (correction pending / unparseable) invalidates; re-running is a no-op", async () => {
    const { b, admin, audit } = await related();
    b.normalized_value = null;
    await reevaluateIndicatorRelationships(admin.client, b.id, null);
    const count = audit.length;
    expect(await reevaluateIndicatorRelationships(admin.client, b.id, null)).toMatchObject({ needsReview: 0, unchanged: 2 });
    expect(audit).toHaveLength(count);
  });

  it("reactivates the existing row when the value returns to the recorded one — no duplicate", async () => {
    const { b, rels, admin } = await related();
    const before = rels.length;
    b.normalized_value = null;
    await reevaluateIndicatorRelationships(admin.client, b.id, null);
    b.normalized_value = "https://novatrade.com/";
    expect(await reevaluateIndicatorRelationships(admin.client, b.id, ANALYST)).toMatchObject({ reactivated: 2 });
    await runMatching(admin.client, R2);
    expect(rels).toHaveLength(before);
    expect(rels.every((r) => r.review_status === "active")).toBe(true);
  });

  it("re-matching a stale pair under different values keeps it in review (conflict), never duplicates", async () => {
    const { a, b, rels, admin } = await related();
    b.normalized_value = "https://www.novatrade.net/"; // still lead-similar to a, but a different relationship type
    await reevaluateIndicatorRelationships(admin.client, b.id, null);
    const summary = await runMatching(admin.client, R2);
    expect(summary.conflicts).toBeGreaterThan(0);
    expect(rels.find((r) => r.indicator_a_id === a.id && r.indicator_b_id === b.id)!.review_status).toBe("needs_review");
    expect(rels.filter((r) => r.indicator_a_id === a.id && r.indicator_b_id === b.id)).toHaveLength(1);
  });

  it("re-reads values when the database reports a concurrent change", async () => {
    const { b, admin } = await related();
    let calls = 0;
    const original = admin.client.rpc.bind(admin.client);
    (admin.client as unknown as { rpc: unknown }).rpc = async (name: string, args: Record<string, unknown>) => {
      if (name === "reevaluate_relationship" && calls++ === 0) {
        b.normalized_value = "https://changed.example/"; // lands between our read and the RPC
      }
      return original(name, args);
    };
    expect(await reevaluateIndicatorRelationships(admin.client, b.id, null)).toMatchObject({ needsReview: 2, errors: 0 });
  });

  it("rejects non-UUID ids instead of interpolating them into a filter", async () => {
    const { admin } = db([]);
    expect(await reevaluateIndicatorRelationships(admin.client, "x),id.neq.(y", null)).toMatchObject({ checked: 0, errors: 1 });
    expect(admin.calls.filter((c) => c.kind === "select")).toEqual([]);
  });

  it("leadStillSimilar only accepts the recorded algorithm", () => {
    expect(leadStillSimilar("url_tld_subdomain_v1", "https://novatrade.com/", "https://novatrade.net/")).toBe(true);
    expect(leadStillSimilar("other_v1", "https://novatrade.com/", "https://novatrade.net/")).toBe(false);
    expect(leadStillSimilar("url_tld_subdomain_v1", null, "https://novatrade.net/")).toBe(false);
  });
});

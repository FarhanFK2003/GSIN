// Seed runner against an in-memory, stateful stand-in for Supabase (tables, upsert on
// seed_key, Storage, Auth admin, and the matching / corroboration RPCs). The real seed
// orchestration, production normalizer, matching engine and match rules run unchanged; the
// RPCs mirror record_relationship and recalculate_indicator_corroboration. The SQL side
// (constraints, triggers, the real functions) is verified in supabase/verify/task11_seed.sql.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decideCorroboration, type CorroborationLevel } from "@/lib/matching/independenceChecker";

vi.mock("server-only", () => ({}));

const { runSeed } = await import("./runSeed");
const { EXPECTED_RELATIONSHIPS, SEED_EVIDENCE, SEED_INDICATOR_INPUTS, SEED_REPORTS } = await import("./seedPlan");

type Row = Record<string, unknown>;
type Filter = [string, string, unknown];

function memorySupabase() {
  let seq = 0;
  const id = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const tables: Record<string, Row[]> = { scam_reports: [], evidence_files: [], indicators: [], relationships: [] };
  const objects = new Map<string, Uint8Array>();
  const users: { id: string; email: string }[] = [];
  const log = { inserts: 0, updates: 0, uploads: 0, createdUsers: 0, rpc: {} as Record<string, number> };
  const failures = { insertInto: null as string | null, uploadOnce: false };

  const matches = (row: Row, filters: Filter[]) =>
    filters.every(([op, col, v]) => {
      const value = row[col];
      if (op === "eq") return value === v;
      if (op === "neq") return value !== v;
      if (op === "in") return (v as unknown[]).includes(value);
      if (op === "not.is") return value !== null && value !== undefined;
      if (op === "like") return typeof value === "string" && value.includes(String(v).replaceAll("%", ""));
      if (op === "or") return String(v).split(",").some((c) => { const [k, , x] = c.split("."); return row[k] === x; });
      throw new Error(`unsupported filter ${op}`);
    });
  const project = (row: Row, columns: string) =>
    Object.fromEntries(columns.split(",").map((c) => c.trim()).map((c) => [c, row[c] ?? null]));

  function select(table: string, columns: string) {
    const filters: Filter[] = [];
    let limit = Infinity;
    const run = () => tables[table].filter((r) => matches(r, filters)).slice(0, limit).map((r) => project(r, columns));
    const chain = {
      eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), chain),
      neq: (c: string, v: unknown) => (filters.push(["neq", c, v]), chain),
      in: (c: string, v: unknown) => (filters.push(["in", c, v]), chain),
      like: (c: string, v: unknown) => (filters.push(["like", c, v]), chain),
      not: (c: string, op: string, v: unknown) => (filters.push([`not.${op}`, c, v]), chain),
      or: (expr: string) => (filters.push(["or", "", expr]), chain),
      order: () => chain,
      limit: (n: number) => ((limit = n), chain),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: <R>(resolve: (v: { data: Row[]; error: null }) => R) => Promise.resolve({ data: run(), error: null }).then(resolve),
    };
    return chain;
  }

  function insertRow(table: string, row: Row) {
    const defaults: Record<string, Row> = {
      scam_reports: { status: "active", extraction_status: "pending", matching_status: "pending", created_at: new Date().toISOString() },
      indicators: {},
      evidence_files: { uploaded_at: new Date().toISOString() },
      relationships: { review_status: "active", corroboration_level: "unverified", discovery_timestamp: new Date().toISOString() },
    };
    tables[table].push({ id: id(), ...defaults[table], ...row });
    log.inserts++;
  }

  const client = {
    from: (table: string) => ({
      select: (columns: string) => select(table, columns),
      upsert: async (rows: Row[], opts: { onConflict: string; ignoreDuplicates: boolean }) => {
        if (failures.insertInto === table) {
          failures.insertInto = null;
          return { error: { message: `simulated outage writing ${table}` } };
        }
        expect(opts).toEqual({ onConflict: "seed_key", ignoreDuplicates: true });
        for (const row of rows) {
          if (!tables[table].some((r) => r.seed_key === row.seed_key)) insertRow(table, row);
        }
        return { error: null };
      },
      update: (values: Row) => {
        const filters: Filter[] = [];
        const chain = {
          eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), chain),
          in: (c: string, v: unknown) => (filters.push(["in", c, v]), chain),
          then: <R>(resolve: (v: { error: null }) => R) => {
            for (const row of tables[table].filter((r) => matches(r, filters))) {
              Object.assign(row, values);
              log.updates++;
            }
            return Promise.resolve({ error: null }).then(resolve);
          },
        };
        return chain;
      },
    }),
    rpc: async (name: string, args: Row) => {
      log.rpc[name] = (log.rpc[name] ?? 0) + 1;
      if (name === "record_relationship") {
        const x = tables.indicators.find((i) => i.id === args.p_indicator_x)!;
        const y = tables.indicators.find((i) => i.id === args.p_indicator_y)!;
        if (x.report_id !== args.p_report_x || y.report_id !== args.p_report_y || x.report_id === y.report_id) {
          return { data: { status: "rejected", reason: "ownership_mismatch" }, error: null };
        }
        const [a, b] = (x.report_id as string) < (y.report_id as string) ? [x, y] : [y, x];
        const existing = tables.relationships.find((r) => r.indicator_a_id === a.id && r.indicator_b_id === b.id);
        if (existing) return { data: { status: "exists" }, error: null };
        insertRow("relationships", {
          report_a_id: a.report_id,
          report_b_id: b.report_id,
          indicator_a_id: a.id,
          indicator_b_id: b.id,
          relationship_type: args.p_type,
          shared_normalized_value: a.normalized_value,
          similarity_score: args.p_similarity_score,
          normalization_rule: a.normalization_rule,
          similarity_algorithm: args.p_similarity_algorithm,
        });
        return { data: { status: "created" }, error: null };
      }
      if (name === "recalculate_indicator_corroboration") {
        const x = tables.indicators.find((i) => i.id === args.p_indicator_id)!;
        const prov = (ind: Row) => {
          const report = tables.scam_reports.find((r) => r.id === ind.report_id)!;
          const file = tables.evidence_files.find((e) => e.id === ind.evidence_file_id);
          return {
            indicatorId: ind.id as string,
            analystId: report.analyst_id as string,
            evidenceFileId: (ind.evidence_file_id as string) ?? null,
            contentHash: (file?.content_hash as string) ?? null,
          };
        };
        const candidates = tables.relationships
          .filter((r) => r.indicator_a_id === x.id || r.indicator_b_id === x.id)
          .map((r) => {
            const y = tables.indicators.find((i) => i.id === (r.indicator_a_id === x.id ? r.indicator_b_id : r.indicator_a_id))!;
            return {
              supporter: prov(y),
              relationshipType: r.relationship_type as "exact_match" | "similarity_lead",
              relationshipReviewStatus: r.review_status as string,
              relationshipLevel: r.corroboration_level as CorroborationLevel,
              supporterLevel: y.corroboration_level as CorroborationLevel,
              valuesStillMatch: x.normalized_value === r.shared_normalized_value && y.normalized_value === r.shared_normalized_value,
            };
          });
        const decision = decideCorroboration(prov(x), x.corroboration_level as CorroborationLevel, candidates);
        const changed = decision.level !== x.corroboration_level;
        if (changed) {
          x.corroboration_level = decision.level;
          log.updates++;
        }
        return { data: { status: changed ? decision.level === "corroborated" ? "corroborated" : "downgraded" : "unchanged" }, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, bytes: Uint8Array, opts: Row) => {
          expect(bucket).toBe("evidence");
          expect(opts).toEqual({ contentType: "text/plain", upsert: false });
          if (failures.uploadOnce) {
            failures.uploadOnce = false;
            return { data: null, error: { message: "simulated storage outage" } };
          }
          if (objects.has(path)) return { data: null, error: { message: "The resource already exists" } };
          objects.set(path, bytes);
          log.uploads++;
          return { data: { path }, error: null };
        },
      }),
    },
    auth: {
      admin: {
        listUsers: async ({ page, perPage }: { page: number; perPage: number }) => ({
          data: { users: users.slice((page - 1) * perPage, page * perPage) },
          error: null,
        }),
        createUser: async (attrs: { email: string; password: string; email_confirm: boolean }) => {
          expect(attrs.email_confirm).toBe(true);
          const user = { id: id(), email: attrs.email };
          users.push(user);
          log.createdUsers++;
          return { data: { user }, error: null };
        },
      },
    },
  };
  return { client: client as unknown as SupabaseClient, tables, objects, users, log, failures };
}

const PASSWORD = "correct-horse-battery-staple";
const now = () => new Date("2026-12-03T09:00:00Z");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("runSeed on a fresh environment", () => {
  it("creates the analysts, reports, evidence and indicators and discovers exactly the seven expected relationships", async () => {
    const db = memorySupabase();
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });

    expect(result.analysts).toEqual({ created: 2, existing: 0 });
    expect(result.reports).toEqual({ created: 3, existing: 0 });
    expect(result.evidence).toEqual({ created: 4, existing: 0, uploaded: 4, alreadyStored: 0 });
    expect(result.indicators).toEqual({ created: 15, existing: 0 });
    expect(result.matching.map((m) => m.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    expect(result.relationships.ok).toBe(true);
    expect(result.relationships.found).toHaveLength(7);
    expect(result.relationships.unexpected).toEqual([]);
    expect(result.drift).toEqual([]);
    expect(db.tables.relationships).toHaveLength(7);
    expect(db.tables.relationships.filter((r) => r.relationship_type === "similarity_lead")).toHaveLength(1);
  });

  it("records seed_script provenance, production normalization, and evidence with server-side hashes", async () => {
    const db = memorySupabase();
    await runSeed(db.client, { analystPassword: PASSWORD, now });
    const phone = db.tables.indicators.find((i) => i.seed_key === "seed:indicator:A:phone")!;
    expect(phone).toMatchObject({
      extraction_method: "seed_script",
      extraction_model_id: null,
      raw_value: "+1 202 555 0147",
      original_extraction_value: "+1 202 555 0147",
      normalized_value: "+12025550147",
      normalization_rule: "phone_e164_libphonenumber_v1",
      extraction_timestamp: "2026-12-03T09:00:00.000Z",
    });
    expect(db.tables.indicators.every((i) => i.extraction_method === "seed_script" && i.evidence_file_id)).toBe(true);
    for (const file of db.tables.evidence_files) {
      expect(file.content_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(file.storage_path).toMatch(new RegExp(`^${file.report_id}/[0-9a-f-]{36}\\.txt$`));
      expect(String(file.storage_path)).not.toContain("evidence-");
      expect(db.objects.has(file.storage_path as string)).toBe(true);
    }
    const ownerOf = (key: string) => db.tables.scam_reports.find((r) => r.seed_key === key)!.analyst_id;
    expect(ownerOf("seed:report:A")).toBe(ownerOf("seed:report:B"));
    expect(ownerOf("seed:report:C")).not.toBe(ownerOf("seed:report:A"));
    expect(db.tables.scam_reports.every((r) => r.extraction_status === "succeeded")).toBe(true);
  });

  it("demonstrates corroboration: A↔C pairs (different analysts and files) corroborate; A↔B (same analyst) do not; the lead never does", async () => {
    const db = memorySupabase();
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.corroboration).toMatchObject({
      "seed:indicator:A:phone": "corroborated",
      "seed:indicator:C:phone": "corroborated",
      "seed:indicator:A:company": "corroborated",
      "seed:indicator:B:company": "corroborated",
      "seed:indicator:C:company": "corroborated",
      "seed:indicator:A:url": "unverified",
      "seed:indicator:B:url": "unverified",
      "seed:indicator:A:telegram": "unverified",
      "seed:indicator:B:portal": "unverified",
      "seed:indicator:C:portal": "unverified",
    });
  });

  it("never prints or stores the analyst password", async () => {
    const db = memorySupabase();
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    expect(JSON.stringify(db.tables)).not.toContain(PASSWORD);
  });
});

describe("idempotency", () => {
  it("a second run creates nothing and changes no seed data", async () => {
    const db = memorySupabase();
    await runSeed(db.client, { analystPassword: PASSWORD, now });
    // Everything except the matching run's own timestamp.
    const withoutRunTimestamp = () =>
      JSON.stringify({ ...db.tables, scam_reports: db.tables.scam_reports.map((r) => ({ ...r, matching_updated_at: null })) });
    const snapshot = withoutRunTimestamp();
    const before = { ...db.log };

    const second = await runSeed(db.client, { analystPassword: PASSWORD, now });

    expect(second.analysts).toEqual({ created: 0, existing: 2 });
    expect(second.reports).toEqual({ created: 0, existing: 3 });
    expect(second.evidence).toEqual({ created: 0, existing: 4, uploaded: 0, alreadyStored: 0 });
    expect(second.indicators).toEqual({ created: 0, existing: 15 });
    expect(second.relationships.ok).toBe(true);
    expect(db.log.inserts).toBe(before.inserts);
    expect(db.log.uploads).toBe(before.uploads);
    expect(db.log.createdUsers).toBe(before.createdUsers);
    // Only the per-report matching-run bookkeeping (matching_status / matching_updated_at) is rewritten.
    expect(db.log.updates - before.updates).toBe(3);
    expect(withoutRunTimestamp()).toBe(snapshot);
  });

  it("recovers from a failed run: the next run completes without duplicates", async () => {
    const db = memorySupabase();
    db.failures.insertInto = "indicators";
    await expect(runSeed(db.client, { analystPassword: PASSWORD, now })).rejects.toThrow("simulated outage writing indicators");
    expect(db.tables.indicators).toHaveLength(0);
    expect(db.tables.evidence_files).toHaveLength(4);

    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.reports).toEqual({ created: 0, existing: 3 });
    expect(result.evidence).toMatchObject({ created: 0, existing: 4 });
    expect(result.indicators).toEqual({ created: 15, existing: 0 });
    expect(result.relationships.ok).toBe(true);
    expect(db.tables.scam_reports).toHaveLength(3);
    expect(db.tables.relationships).toHaveLength(7);
  });

  it("an object stored by a failed run (row missing) is kept, not re-uploaded or duplicated", async () => {
    const db = memorySupabase();
    db.failures.insertInto = "evidence_files";
    await expect(runSeed(db.client, { analystPassword: PASSWORD, now })).rejects.toThrow();
    expect(db.objects.size).toBe(4);
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.evidence).toEqual({ created: 4, existing: 0, uploaded: 0, alreadyStored: 4 });
    expect(db.objects.size).toBe(4);
    expect(db.tables.evidence_files).toHaveLength(4);
  });

  it("a storage outage fails the run cleanly; the next run completes", async () => {
    const db = memorySupabase();
    db.failures.uploadOnce = true;
    await expect(runSeed(db.client, { analystPassword: PASSWORD, now })).rejects.toThrow("simulated storage outage");
    expect((await runSeed(db.client, { analystPassword: PASSWORD, now })).relationships.ok).toBe(true);
  });

  it("existing seed rows that differ from the plan are reported as drift, never rewritten", async () => {
    const db = memorySupabase();
    await runSeed(db.client, { analystPassword: PASSWORD, now });
    const wallet = db.tables.indicators.find((i) => i.seed_key === "seed:indicator:A:wallet")!;
    wallet.normalized_value = "tampered";
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.drift).toEqual(["seed:indicator:A:wallet: normalized value differs from the seed plan"]);
    expect(wallet.normalized_value).toBe("tampered");
  });
});

describe("plan coverage", () => {
  it("covers every report, evidence file and indicator in the plan", () => {
    expect(SEED_REPORTS.map((r) => r.seedKey)).toEqual(["seed:report:A", "seed:report:B", "seed:report:C"]);
    expect(SEED_EVIDENCE).toHaveLength(4);
    expect(SEED_INDICATOR_INPUTS).toHaveLength(15);
    expect(EXPECTED_RELATIONSHIPS).toHaveLength(7);
  });
});

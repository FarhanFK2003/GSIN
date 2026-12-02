// In-memory, stateful stand-in for the Supabase client used by the seed and the MVP Core
// checkpoint: tables with seed_key upserts and PostgREST-style filters, Storage (upload,
// createSignedUrl), Auth admin, and the record_relationship / corroboration RPCs mirrored
// from the SQL functions. The real SQL is verified in supabase/verify/*.sql.
import type { SupabaseClient } from "@supabase/supabase-js";
import { expect } from "vitest";
import { decideCorroboration, type CorroborationLevel } from "@/lib/matching/independenceChecker";

type Row = Record<string, unknown>;
type Filter = [string, string, unknown];

export function memorySupabase() {
  let seq = 0;
  const id = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const tables: Record<string, Row[]> = { scam_reports: [], evidence_files: [], indicators: [], relationships: [] };
  const objects = new Map<string, Uint8Array>();
  const users: { id: string; email: string }[] = [];
  const log = { inserts: 0, updates: 0, uploads: 0, createdUsers: 0, rpc: {} as Record<string, number>, signedUrls: [] as { bucket: string; path: string; expiresIn: number }[] };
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
        // Signed URL for an existing object only (as Storage does).
        createSignedUrl: async (path: string, expiresIn: number) => {
          log.signedUrls.push({ bucket, path, expiresIn });
          if (!objects.has(path)) return { data: null, error: { message: "Object not found" } };
          return { data: { signedUrl: `https://storage.invalid/object/sign/${bucket}/${path}?token=t&exp=${expiresIn}` }, error: null };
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

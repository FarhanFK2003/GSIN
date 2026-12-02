// Seed runner (Task 11). Server-only; called by scripts/seed.ts with the service-role
// client. Idempotent per entity, keyed on deterministic seed_key values:
//   - each entity is looked up by seed_key and INSERTED only if missing
//     (upsert ... onConflict seed_key, ignoreDuplicates → ON CONFLICT DO NOTHING), so a
//     repeated run creates nothing and a run after a partial failure completes the rest;
//   - existing seed rows are never updated: provenance stays as first written; any
//     difference from the plan is reported as drift (and fails the run), not "repaired";
//   - relationships are discovered by the production matching engine (record_relationship)
//     — not inserted by hand — and then checked against the seven expected relationships.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runMatchingAndRecordStatus } from "@/lib/matching/matchingEngine";
import {
  EXPECTED_RELATIONSHIPS,
  SEED_ANALYSTS,
  SEED_EVIDENCE,
  SEED_REPORTS,
  seedIndicators,
  seedObjectName,
  sha256Hex,
  type SeedAnalystKey,
  type SeedReportKey,
} from "./seedPlan";

export const SEED_EXTRACTION_METHOD = "seed_script";
export const EVIDENCE_BUCKET = "evidence";

export interface EntityCounts {
  created: number;
  existing: number;
}

export interface RelationshipCheck {
  ok: boolean;
  found: string[];
  missing: string[];
  unexpected: string[];
}

export interface SeedResult {
  analysts: EntityCounts;
  reports: EntityCounts;
  evidence: EntityCounts & { uploaded: number; alreadyStored: number };
  indicators: EntityCounts;
  matching: { report: SeedReportKey; status: string }[];
  relationships: RelationshipCheck;
  corroboration: Record<string, string>;
  drift: string[];
}

export class SeedError extends Error {}

function fail(step: string, error: { message: string } | null | undefined): never {
  throw new SeedError(`${step} failed: ${error?.message ?? "no result"}`);
}

async function ensureAnalysts(admin: SupabaseClient, password: string, counts: EntityCounts): Promise<Record<SeedAnalystKey, string>> {
  const wanted = new Map(SEED_ANALYSTS.map((a) => [a.email.toLowerCase(), a]));
  const ids: Partial<Record<SeedAnalystKey, string>> = {};
  for (let page = 1; page <= 50 && Object.keys(ids).length < wanted.size; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) fail("listing auth users", error);
    for (const user of data.users) {
      const analyst = user.email ? wanted.get(user.email.toLowerCase()) : undefined;
      if (analyst) ids[analyst.key] = user.id;
    }
    if (data.users.length < 200) break;
  }
  for (const analyst of SEED_ANALYSTS) {
    if (ids[analyst.key]) {
      counts.existing++;
      continue;
    }
    const { data, error } = await admin.auth.admin.createUser({
      email: analyst.email,
      password,
      email_confirm: true,
      user_metadata: { display_name: analyst.displayName },
      app_metadata: { gsin_seed: true },
    });
    if (error || !data.user) fail(`creating seed analyst ${analyst.key}`, error);
    ids[analyst.key] = data.user.id;
    counts.created++;
  }
  return ids as Record<SeedAnalystKey, string>;
}

/** Returns rows by seed_key for the given keys. */
async function bySeedKey<T extends { seed_key: string }>(admin: SupabaseClient, table: string, columns: string, keys: string[]) {
  const { data, error } = await admin.from(table).select(columns).in("seed_key", keys);
  if (error) fail(`reading ${table}`, error);
  return new Map(((data ?? []) as unknown as T[]).map((row) => [row.seed_key, row]));
}

/** Inserts rows whose seed_key is new; never updates an existing row. */
async function insertMissing(admin: SupabaseClient, table: string, rows: Record<string, unknown>[]) {
  if (rows.length === 0) return;
  const { error } = await admin.from(table).upsert(rows, { onConflict: "seed_key", ignoreDuplicates: true });
  if (error) fail(`inserting into ${table}`, error);
}

export async function runSeed(admin: SupabaseClient, options: { analystPassword: string; now?: () => Date }): Promise<SeedResult> {
  const now = options.now ?? (() => new Date());
  const result: SeedResult = {
    analysts: { created: 0, existing: 0 },
    reports: { created: 0, existing: 0 },
    evidence: { created: 0, existing: 0, uploaded: 0, alreadyStored: 0 },
    indicators: { created: 0, existing: 0 },
    matching: [],
    relationships: { ok: false, found: [], missing: [], unexpected: [] },
    corroboration: {},
    drift: [],
  };

  // 1. Analysts
  const analystIds = await ensureAnalysts(admin, options.analystPassword, result.analysts);

  // 2. Reports
  type ReportRow = { id: string; seed_key: string; analyst_id: string; title: string; extraction_status: string };
  const reportColumns = "id, seed_key, analyst_id, title, extraction_status";
  const reportKeys = SEED_REPORTS.map((r) => r.seedKey);
  let reports = await bySeedKey<ReportRow>(admin, "scam_reports", reportColumns, reportKeys);
  const newReports = SEED_REPORTS.filter((r) => !reports.has(r.seedKey));
  result.reports.existing = SEED_REPORTS.length - newReports.length;
  await insertMissing(
    admin,
    "scam_reports",
    newReports.map((r) => ({ seed_key: r.seedKey, analyst_id: analystIds[r.analyst], title: r.title, description: r.description })),
  );
  result.reports.created = newReports.length;
  reports = await bySeedKey<ReportRow>(admin, "scam_reports", reportColumns, reportKeys);
  const reportId = {} as Record<SeedReportKey, string>;
  for (const r of SEED_REPORTS) {
    const row = reports.get(r.seedKey);
    if (!row) throw new SeedError(`report ${r.seedKey} missing after insert`);
    reportId[r.key] = row.id;
    if (row.analyst_id !== analystIds[r.analyst]) result.drift.push(`${r.seedKey}: authored by another account`);
    if (row.title !== r.title) result.drift.push(`${r.seedKey}: title differs from the seed plan`);
  }

  // 3. Evidence: object first (deterministic path, never overwritten), then its row.
  type EvidenceRow = { id: string; seed_key: string; report_id: string; content_hash: string; storage_path: string };
  const evidenceColumns = "id, seed_key, report_id, content_hash, storage_path";
  const evidenceKeys = SEED_EVIDENCE.map((e) => e.seedKey);
  let evidence = await bySeedKey<EvidenceRow>(admin, "evidence_files", evidenceColumns, evidenceKeys);
  const newEvidence: Record<string, unknown>[] = [];
  for (const e of SEED_EVIDENCE) {
    const hash = sha256Hex(e.content);
    const existing = evidence.get(e.seedKey);
    if (existing) {
      result.evidence.existing++;
      if (existing.content_hash !== hash) result.drift.push(`${e.seedKey}: stored content hash differs from the seed plan`);
      continue;
    }
    const bytes = new TextEncoder().encode(e.content);
    const storagePath = `${reportId[e.report]}/${seedObjectName(e.seedKey)}.txt`;
    const upload = await admin.storage
      .from(EVIDENCE_BUCKET)
      .upload(storagePath, bytes, { contentType: "text/plain", upsert: false });
    if (upload.error) {
      // A previous partial run stored the object but not its row: keep that object.
      if (/exist|duplicate/i.test(upload.error.message)) result.evidence.alreadyStored++;
      else fail(`uploading ${e.seedKey}`, upload.error);
    } else {
      result.evidence.uploaded++;
    }
    newEvidence.push({
      seed_key: e.seedKey,
      report_id: reportId[e.report],
      file_name: e.fileName,
      storage_path: storagePath,
      mime_type: "text/plain",
      size_bytes: bytes.length,
      content_hash: hash,
      extraction_status: "succeeded",
      extraction_path: "direct_text",
      extracted_text: e.content,
    });
  }
  await insertMissing(admin, "evidence_files", newEvidence);
  result.evidence.created = newEvidence.length;
  evidence = await bySeedKey<EvidenceRow>(admin, "evidence_files", evidenceColumns, evidenceKeys);
  const evidenceId = (key: string) => {
    const row = evidence.get(key);
    if (!row) throw new SeedError(`evidence ${key} missing after insert`);
    return row.id;
  };

  // 4. Indicators (normalized with the production rules; seed_script provenance)
  type IndicatorRow = { id: string; seed_key: string; raw_value: string; normalized_value: string | null; extraction_method: string };
  const indicatorColumns = "id, seed_key, raw_value, normalized_value, extraction_method";
  const plan = seedIndicators();
  let indicators = await bySeedKey<IndicatorRow>(admin, "indicators", indicatorColumns, plan.map((i) => i.seedKey));
  const timestamp = now().toISOString();
  const newIndicators = plan
    .filter((i) => !indicators.has(i.seedKey))
    .map((i) => ({
      seed_key: i.seedKey,
      report_id: reportId[i.report],
      evidence_file_id: evidenceId(i.evidence),
      indicator_type: i.type,
      raw_value: i.rawValue,
      original_extraction_value: i.rawValue,
      normalized_value: i.normalizedValue,
      normalization_rule: i.normalizationRule,
      extraction_method: SEED_EXTRACTION_METHOD,
      extraction_model_id: null,
      extraction_timestamp: timestamp,
      review_status: "pending",
      corroboration_level: "unverified",
      confidence_score: null,
    }));
  result.indicators.existing = plan.length - newIndicators.length;
  await insertMissing(admin, "indicators", newIndicators);
  result.indicators.created = newIndicators.length;
  indicators = await bySeedKey<IndicatorRow>(admin, "indicators", indicatorColumns, plan.map((i) => i.seedKey));
  const indicatorId = {} as Record<string, string>;
  for (const i of plan) {
    const row = indicators.get(i.seedKey);
    if (!row) throw new SeedError(`indicator ${i.seedKey} missing after insert`);
    indicatorId[i.seedKey] = row.id;
    if (row.extraction_method !== SEED_EXTRACTION_METHOD) result.drift.push(`${i.seedKey}: not seed_script provenance`);
    if (row.normalized_value !== i.normalizedValue) result.drift.push(`${i.seedKey}: normalized value differs from the seed plan`);
  }

  // Indicators exist: mark the seed reports' extraction as complete (first run only — the
  // filter makes this a no-op afterwards) so the UI does not offer an AI run for them.
  const pending = SEED_REPORTS.filter((r) => reports.get(r.seedKey)?.extraction_status === "pending").map((r) => reportId[r.key]);
  if (pending.length > 0) {
    const { error } = await admin
      .from("scam_reports")
      .update({ extraction_status: "succeeded", extraction_error: null, extraction_updated_at: timestamp })
      .in("id", pending)
      .eq("extraction_status", "pending");
    if (error) fail("recording seed extraction status", error);
  }

  // 5. Matching with the production engine (record_relationship + corroboration).
  for (const r of SEED_REPORTS) {
    const outcome = await runMatchingAndRecordStatus(admin, reportId[r.key]);
    result.matching.push({ report: r.key, status: outcome.status });
  }

  // 6. Task 11.2 verification
  result.relationships = await verifySeedRelationships(admin, reportId, indicatorId);
  const levels = await admin.from("indicators").select("seed_key, corroboration_level").in("seed_key", plan.map((i) => i.seedKey));
  if (levels.error) fail("reading corroboration levels", levels.error);
  for (const row of (levels.data ?? []) as { seed_key: string; corroboration_level: string }[]) {
    result.corroboration[row.seed_key] = row.corroboration_level;
  }
  return result;
}

const describeKey = (type: string, a: string, b: string) => `${type} ${[a, b].sort().join(" ~ ")}`;

/** Compares the relationships among the seed reports with EXPECTED_RELATIONSHIPS. */
export async function verifySeedRelationships(
  admin: SupabaseClient,
  reportId: Record<SeedReportKey, string>,
  indicatorId: Record<string, string>,
): Promise<RelationshipCheck> {
  const ids = Object.values(reportId);
  const { data, error } = await admin
    .from("relationships")
    .select("indicator_a_id, indicator_b_id, relationship_type, report_a_id, report_b_id, review_status")
    .in("report_a_id", ids)
    .in("report_b_id", ids);
  if (error) fail("reading seed relationships", error);
  const seedKeyOf = new Map(Object.entries(indicatorId).map(([key, id]) => [id, key]));
  const actual = new Set<string>();
  for (const row of (data ?? []) as { indicator_a_id: string; indicator_b_id: string; relationship_type: string; review_status: string }[]) {
    const a = seedKeyOf.get(row.indicator_a_id) ?? row.indicator_a_id;
    const b = seedKeyOf.get(row.indicator_b_id) ?? row.indicator_b_id;
    actual.add(describeKey(row.review_status === "active" ? row.relationship_type : `${row.relationship_type}(${row.review_status})`, a, b));
  }
  const expected = new Set(EXPECTED_RELATIONSHIPS.map((r) => describeKey(r.type, r.indicators[0], r.indicators[1])));
  const found = [...expected].filter((k) => actual.has(k));
  const missing = [...expected].filter((k) => !actual.has(k));
  const unexpected = [...actual].filter((k) => !expected.has(k));
  return { ok: missing.length === 0 && unexpected.length === 0, found, missing, unexpected };
}

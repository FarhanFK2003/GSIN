// Matching engine (Task 7). Server-only; receives the service-role client from an
// authorized caller (report-owner action, extraction run) — never directly from a request.
//
//   runMatching(admin, reportId)
//     Compares the report's eligible indicators (non-NULL normalized_value) with indicators
//     of every other report, proposes exact_match / similarity_lead pairs (matchRules.ts)
//     and records each through record_relationship, which — inside one transaction, under
//     row locks — independently re-reads both indicators' report_id, validates membership,
//     distinct reports and the match rule, and inserts idempotently (relationships_unique_pair).
//     Rejected pairs are logged and never inserted.
//
//   reevaluateIndicatorRelationships(admin, indicatorId, actorId)
//     After an indicator's normalized_value changed: re-checks every relationship that
//     references it; invalid ones move to review_status 'needs_review', valid stale ones go
//     back to 'active' (reevaluate_relationship; audited; provenance never rewritten).
//
// Similarity leads are potential leads only and never corroboration (Task 8 decides
// corroboration and must ignore relationships whose review_status is 'needs_review').
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { INDICATOR_TYPES, type IndicatorType } from "@/lib/extraction/types";
import { recalculateCorroboration } from "./corroboration";
import {
  URL_SIMILARITY_ALGORITHM,
  parseUrlForSimilarity,
  proposeMatches,
  urlSimilarity,
  type MatchableIndicator,
  type ProposedMatch,
} from "./matchRules";

/** Upper bounds per query (MVP scale); results beyond them are reported as truncated. */
export const MATCHING_LIMITS = {
  reportIndicators: 500,
  candidatesPerQuery: 500,
  valuesPerQuery: 100,
  relationshipsPerIndicator: 1000,
} as const;

export interface MatchingSummary {
  proposed: number;
  created: number;
  existing: number;
  reactivated: number;
  conflicts: number;
  rejected: number;
  errors: number;
  truncated: boolean;
  /** Task 8: indicators whose corroboration was recalculated, and failures among them. */
  corroborationChecked: number;
  corroborationErrors: number;
}

export type RecordStatus = "created" | "exists" | "reactivated" | "conflict" | "rejected" | "error";

interface IndicatorRow {
  id: string;
  report_id: string;
  indicator_type: string;
  normalized_value: string | null;
}

const INDICATOR_COLUMNS = "id, report_id, indicator_type, normalized_value";

function toMatchable(row: IndicatorRow): MatchableIndicator | null {
  if (!(INDICATOR_TYPES as readonly string[]).includes(row.indicator_type)) return null;
  return {
    id: row.id,
    reportId: row.report_id,
    type: row.indicator_type as IndicatorType,
    normalizedValue: row.normalized_value,
  };
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

class MatchingQueryError extends Error {}

/** Records one proposal through the validating SQL function. */
export async function recordProposal(admin: SupabaseClient, proposal: ProposedMatch): Promise<RecordStatus> {
  const { data, error } = await admin.rpc("record_relationship", {
    p_indicator_x: proposal.a.id,
    p_report_x: proposal.a.reportId,
    p_indicator_y: proposal.b.id,
    p_report_y: proposal.b.reportId,
    p_type: proposal.type,
    p_similarity_score: proposal.score,
    p_similarity_algorithm: proposal.algorithm,
  });
  if (error || !data) {
    console.error("relationship insert failed", {
      indicatorA: proposal.a.id,
      indicatorB: proposal.b.id,
      error: error?.message,
    });
    return "error";
  }
  const result = data as { status: RecordStatus; reason?: string };
  if (result.status === "rejected") {
    // Ownership / eligibility validation failed: the pair is discarded and logged.
    console.warn("relationship rejected by validation", {
      indicatorA: proposal.a.id,
      reportA: proposal.a.reportId,
      indicatorB: proposal.b.id,
      reportB: proposal.b.reportId,
      type: proposal.type,
      reason: result.reason,
    });
  }
  return result.status;
}

async function loadCandidates(
  admin: SupabaseClient,
  reportId: string,
  own: MatchableIndicator[],
  summary: MatchingSummary,
): Promise<MatchableIndicator[]> {
  const candidates = new Map<string, MatchableIndicator>();
  const take = (rows: IndicatorRow[] | null) => {
    const list = rows ?? [];
    if (list.length >= MATCHING_LIMITS.candidatesPerQuery) summary.truncated = true;
    for (const row of list) {
      const m = toMatchable(row);
      if (m && m.normalizedValue !== null && m.reportId !== reportId) candidates.set(m.id, m);
    }
  };

  // Exact candidates: same type and identical normalized value, in other reports.
  const valuesByType = new Map<IndicatorType, Set<string>>();
  for (const ind of own) {
    if (ind.normalizedValue === null) continue;
    const set = valuesByType.get(ind.type) ?? new Set<string>();
    set.add(ind.normalizedValue);
    valuesByType.set(ind.type, set);
  }
  for (const [type, values] of valuesByType) {
    for (const batch of chunk([...values], MATCHING_LIMITS.valuesPerQuery)) {
      const { data, error } = await admin
        .from("indicators")
        .select(INDICATOR_COLUMNS)
        .eq("indicator_type", type)
        .in("normalized_value", batch)
        .neq("report_id", reportId)
        .limit(MATCHING_LIMITS.candidatesPerQuery);
      if (error) throw new MatchingQueryError(`exact candidate lookup failed: ${error.message}`);
      take(data as IndicatorRow[] | null);
    }
  }

  // Lead candidates: URLs sharing the registrable label (core); matchRules decides.
  // The core is a plain LDH label (parseUrlForSimilarity), so it is safe in a LIKE pattern.
  const cores = new Set<string>();
  for (const ind of own) {
    if (ind.type !== "url" || ind.normalizedValue === null) continue;
    const parsed = parseUrlForSimilarity(ind.normalizedValue);
    if (parsed) cores.add(parsed.core);
  }
  for (const core of cores) {
    const { data, error } = await admin
      .from("indicators")
      .select(INDICATOR_COLUMNS)
      .eq("indicator_type", "url")
      .like("normalized_value", `%${core}%`)
      .neq("report_id", reportId)
      .limit(MATCHING_LIMITS.candidatesPerQuery);
    if (error) throw new MatchingQueryError(`lead candidate lookup failed: ${error.message}`);
    take(data as IndicatorRow[] | null);
  }
  return [...candidates.values()];
}

/**
 * Matches one report's indicators against all other reports. Idempotent: re-running it
 * creates nothing new for pairs already related. Throws only when the indicators cannot
 * be listed; per-pair failures are counted in `errors`.
 */
export async function runMatching(admin: SupabaseClient, reportId: string): Promise<MatchingSummary> {
  const summary: MatchingSummary = {
    proposed: 0,
    created: 0,
    existing: 0,
    reactivated: 0,
    conflicts: 0,
    rejected: 0,
    errors: 0,
    truncated: false,
    corroborationChecked: 0,
    corroborationErrors: 0,
  };

  const { data, error } = await admin
    .from("indicators")
    .select(INDICATOR_COLUMNS)
    .eq("report_id", reportId)
    .not("normalized_value", "is", null)
    .order("created_at", { ascending: true })
    .limit(MATCHING_LIMITS.reportIndicators);
  if (error) throw new MatchingQueryError(`indicator listing failed: ${error.message}`);
  const rows = (data ?? []) as IndicatorRow[];
  if (rows.length >= MATCHING_LIMITS.reportIndicators) summary.truncated = true;
  const own = rows
    .map(toMatchable)
    .filter((m): m is MatchableIndicator => m !== null && m.normalizedValue !== null && m.reportId === reportId);
  // Task 8: corroboration is recalculated for the report's indicators (including any
  // currently corroborated one without a normalized value) and every matched counterpart.
  const recalc = new Set<string>(own.map((m) => m.id));
  const corroborated = await admin
    .from("indicators")
    .select("id")
    .eq("report_id", reportId)
    .eq("corroboration_level", "corroborated");
  if (corroborated.error) throw new MatchingQueryError(`corroborated listing failed: ${corroborated.error.message}`);
  for (const row of (corroborated.data ?? []) as { id: string }[]) recalc.add(row.id);

  const finish = async () => {
    const c = await recalculateCorroboration(admin, recalc);
    summary.corroborationChecked = c.checked;
    summary.corroborationErrors = c.errors;
    summary.errors += c.errors;
    return summary;
  };
  if (own.length === 0) return finish();

  const candidates = await loadCandidates(admin, reportId, own, summary);
  const proposals = proposeMatches(own, candidates);
  summary.proposed = proposals.length;

  for (const proposal of proposals) {
    const status = await recordProposal(admin, proposal);
    if (status === "created") summary.created++;
    else if (status === "exists") summary.existing++;
    else if (status === "reactivated") summary.reactivated++;
    else if (status === "conflict") summary.conflicts++;
    else if (status === "rejected") summary.rejected++;
    else summary.errors++;
    recalc.add(proposal.a.id);
    recalc.add(proposal.b.id);
  }
  return finish();
}

export interface MatchingOutcome {
  status: "succeeded" | "failed";
  error?: string;
  summary?: MatchingSummary;
}

export const MATCHING_FAILED_MESSAGE = "Matching could not be completed. Use Retry Matching to run it again.";

/**
 * Runs matching and records the report-level matching_status. Never throws: a matching
 * failure only marks matching as failed — the report and its indicators are untouched.
 */
export async function runMatchingAndRecordStatus(admin: SupabaseClient, reportId: string): Promise<MatchingOutcome> {
  let outcome: MatchingOutcome;
  try {
    const summary = await runMatching(admin, reportId);
    outcome =
      summary.errors > 0
        ? { status: "failed", error: MATCHING_FAILED_MESSAGE, summary }
        : { status: "succeeded", summary };
  } catch (error) {
    console.error("matching run failed", { reportId, error: error instanceof Error ? error.message : String(error) });
    outcome = { status: "failed", error: MATCHING_FAILED_MESSAGE };
  }
  try {
    const { error } = await admin
      .from("scam_reports")
      .update({
        matching_status: outcome.status,
        matching_error: outcome.status === "failed" ? (outcome.error ?? MATCHING_FAILED_MESSAGE).slice(0, 500) : null,
        matching_updated_at: new Date().toISOString(),
      })
      .eq("id", reportId);
    if (error) console.error("matching status update failed", { reportId, error: error.message });
  } catch (error) {
    console.error("matching status update failed", { reportId, error: error instanceof Error ? error.message : String(error) });
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// Re-evaluation after an indicator's normalized_value changed
// ---------------------------------------------------------------------------

export interface ReevaluationSummary {
  checked: number;
  needsReview: number;
  reactivated: number;
  unchanged: number;
  corroborationRecheck: number;
  errors: number;
}

interface RelationshipRow {
  id: string;
  indicator_a_id: string;
  indicator_b_id: string;
  relationship_type: "exact_match" | "similarity_lead";
  similarity_algorithm: string | null;
}

/** Lead validity under the recorded algorithm (only url_tld_subdomain_v1 exists). */
export function leadStillSimilar(algorithm: string | null, valueA: string | null, valueB: string | null): boolean {
  if (algorithm !== URL_SIMILARITY_ALGORITHM || valueA === null || valueB === null) return false;
  return urlSimilarity(valueA, valueB) !== null;
}

const MAX_REEVALUATION_ATTEMPTS = 3;

/**
 * Re-checks every relationship that references the indicator. Idempotent; concurrent value
 * changes are detected by reevaluate_relationship ('changed') and re-read. Never throws.
 */
export async function reevaluateIndicatorRelationships(
  admin: SupabaseClient,
  indicatorId: string,
  actorId: string | null = null,
): Promise<ReevaluationSummary> {
  const summary: ReevaluationSummary = {
    checked: 0,
    needsReview: 0,
    reactivated: 0,
    unchanged: 0,
    corroborationRecheck: 0,
    errors: 0,
  };
  const recalc = new Set<string>();
  try {
    // The id is interpolated into a PostgREST filter: accept canonical UUIDs only.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(indicatorId)) {
      throw new MatchingQueryError("invalid indicator id");
    }
    const { data, error } = await admin
      .from("relationships")
      .select("id, indicator_a_id, indicator_b_id, relationship_type, similarity_algorithm")
      .or(`indicator_a_id.eq.${indicatorId},indicator_b_id.eq.${indicatorId}`)
      .limit(MATCHING_LIMITS.relationshipsPerIndicator);
    if (error) throw new MatchingQueryError(`relationship listing failed: ${error.message}`);
    const relationships = (data ?? []) as RelationshipRow[];
    // Task 8: the indicator and every counterpart get their corroboration recalculated
    // afterwards, so stale or invalid relationships stop supporting corroboration.
    recalc.add(indicatorId);
    for (const rel of relationships) {
      recalc.add(rel.indicator_a_id);
      recalc.add(rel.indicator_b_id);
    }

    for (const rel of relationships) {
      summary.checked++;
      let done = false;
      for (let attempt = 0; attempt < MAX_REEVALUATION_ATTEMPTS && !done; attempt++) {
        const values = await admin
          .from("indicators")
          .select("id, normalized_value")
          .in("id", [rel.indicator_a_id, rel.indicator_b_id]);
        if (values.error) throw new MatchingQueryError(`indicator lookup failed: ${values.error.message}`);
        const byId = new Map(
          ((values.data ?? []) as { id: string; normalized_value: string | null }[]).map((r) => [r.id, r.normalized_value]),
        );
        const valueA = byId.get(rel.indicator_a_id) ?? null;
        const valueB = byId.get(rel.indicator_b_id) ?? null;
        const result = await admin.rpc("reevaluate_relationship", {
          p_relationship_id: rel.id,
          p_value_a: valueA,
          p_value_b: valueB,
          p_lead_similar:
            rel.relationship_type === "similarity_lead" && leadStillSimilar(rel.similarity_algorithm, valueA, valueB),
          p_actor: actorId,
        });
        if (result.error || !result.data) {
          console.error("relationship re-evaluation failed", { relationshipId: rel.id, error: result.error?.message });
          summary.errors++;
          done = true;
          break;
        }
        const outcome = result.data as { status: string; corroboration_recheck_required?: boolean };
        if (outcome.status === "changed") continue; // values moved meanwhile: re-read
        done = true;
        if (outcome.status === "needs_review") {
          summary.needsReview++;
          if (outcome.corroboration_recheck_required) summary.corroborationRecheck++;
        } else if (outcome.status === "reactivated") summary.reactivated++;
        else summary.unchanged++;
      }
      if (!done) {
        console.error("relationship re-evaluation kept racing with value changes", { relationshipId: rel.id });
        summary.errors++;
      }
    }
  } catch (error) {
    console.error("relationship re-evaluation failed", {
      indicatorId,
      error: error instanceof Error ? error.message : String(error),
    });
    summary.errors++;
  }
  if (recalc.size > 0) summary.errors += (await recalculateCorroboration(admin, recalc)).errors;
  return summary;
}

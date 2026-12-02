// Applies the normalization engine to stored indicators (Task 6). Server-only; receives the
// service-role client from an authorized caller (report extraction run, manual entry,
// correction). Every write goes through apply_indicator_normalization, which only applies
// a result if raw_value is unchanged — so concurrent corrections and repeated runs are safe.
//
// TASK 7.2 INTEGRATION POINT (relationship re-evaluation; design "Relationship revalidation
// after indicator correction"): whenever applyOne() returns "normalized" or "flagged", the
// indicator's normalized_value may have changed. Task 7.2 must re-evaluate every existing
// relationship referencing that indicator at exactly that point (in both
// normalizePendingIndicators and normalizeIndicatorById). Task 6 deliberately performs no
// matching or relationship changes; no relationships exist before Task 7.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { INDICATOR_TYPES, type IndicatorType } from "@/lib/extraction/types";
import { normalizeIndicatorDetailed } from "./normalizeIndicator";

export type ApplyStatus = "normalized" | "flagged" | "unchanged" | "stale" | "skipped" | "not_found" | "error";

export interface NormalizationSummary {
  normalized: number;
  flagged: number;
  unchanged: number;
  stale: number;
  errors: number;
}

interface IndicatorRow {
  id: string;
  indicator_type: string;
  raw_value: string;
}

function isIndicatorType(value: string): value is IndicatorType {
  return (INDICATOR_TYPES as readonly string[]).includes(value);
}

async function applyOne(admin: SupabaseClient, row: IndicatorRow): Promise<ApplyStatus> {
  if (!isIndicatorType(row.indicator_type)) return "error";
  const outcome = normalizeIndicatorDetailed(row.indicator_type, row.raw_value);
  const { data, error } = await admin.rpc("apply_indicator_normalization", {
    p_indicator_id: row.id,
    p_expected_raw_value: row.raw_value,
    p_normalized_value: outcome.normalizedValue,
    p_rule: outcome.normalizationRule,
  });
  if (error || !data) {
    console.error("indicator normalization failed", { indicatorId: row.id, error: error?.message });
    return "error";
  }
  return (data as { status: ApplyStatus }).status;
}

function tally(summary: NormalizationSummary, status: ApplyStatus) {
  if (status === "normalized") summary.normalized++;
  else if (status === "flagged") summary.flagged++;
  else if (status === "unchanged" || status === "skipped") summary.unchanged++;
  else if (status === "stale") summary.stale++;
  else if (status === "error") summary.errors++;
}

/** Normalizes every indicator of a report that is still pending normalization. Idempotent. */
export async function normalizePendingIndicators(
  admin: SupabaseClient,
  reportId: string,
  options: { limit?: number } = {},
): Promise<NormalizationSummary> {
  const summary: NormalizationSummary = { normalized: 0, flagged: 0, unchanged: 0, stale: 0, errors: 0 };
  const { data, error } = await admin
    .from("indicators")
    .select("id, indicator_type, raw_value")
    .eq("report_id", reportId)
    .eq("normalization_rule", "pending_normalization")
    .order("created_at", { ascending: true })
    .limit(options.limit ?? 500);
  if (error) {
    console.error("pending normalization listing failed", { reportId, error: error.message });
    summary.errors++;
    return summary;
  }
  for (const row of (data ?? []) as IndicatorRow[]) tally(summary, await applyOne(admin, row));
  return summary;
}

/** Normalizes one indicator (after manual entry or an Analyst correction). */
export async function normalizeIndicatorById(admin: SupabaseClient, indicatorId: string): Promise<ApplyStatus> {
  const { data, error } = await admin
    .from("indicators")
    .select("id, indicator_type, raw_value")
    .eq("id", indicatorId)
    .maybeSingle();
  if (error) {
    console.error("indicator lookup for normalization failed", { indicatorId, error: error.message });
    return "error";
  }
  if (!data) return "not_found";
  return applyOne(admin, data as IndicatorRow);
}

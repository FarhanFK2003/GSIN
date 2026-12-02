// Loads an investigation context through the requesting Analyst's RLS-scoped client and
// re-validates the selection (Task 13.2 rule) on the server. Server-only.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLinking, validateSelection } from "@/lib/dashboard/buildDashboard";
import {
  buildInvestigationContext,
  type ContextEvidenceRow,
  type ContextIndicatorRow,
  type ContextRelationshipRow,
  type ContextReportRow,
  type InvestigationContext,
} from "./investigationContext";

export type ContextResult =
  | { ok: true; context: InvestigationContext; reportIds: string[] }
  | { ok: false; error: string; unlinked?: string[] };

export class ContextLoadError extends Error {}

export async function loadInvestigationContext(supabase: SupabaseClient, viewerId: string, selection: string[]): Promise<ContextResult> {
  const ids = [...new Set(selection)];
  const [reports, relationships] = await Promise.all([
    supabase.from("scam_reports").select("id, title, description, created_at, analyst_id").in("id", ids),
    supabase
      .from("relationships")
      .select(
        "id, report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type, shared_normalized_value, similarity_score, similarity_algorithm, normalization_rule, review_status, corroboration_level",
      )
      .in("report_a_id", ids)
      .in("report_b_id", ids)
      .limit(5000),
  ]);
  if (reports.error || relationships.error) {
    throw new ContextLoadError(`context listing failed: ${(reports.error ?? relationships.error)!.message}`);
  }
  const reportRows = (reports.data ?? []) as ContextReportRow[];
  const relationshipRows = (relationships.data ?? []) as ContextRelationshipRow[];
  const check = validateSelection(
    ids,
    new Set(reportRows.map((r) => r.id)),
    relationshipRows.filter(isLinking).map((r): [string, string] => [r.report_a_id, r.report_b_id]),
  );
  if (!check.ok) return check;

  const endpointIds = [...new Set(relationshipRows.flatMap((r) => [r.indicator_a_id, r.indicator_b_id]))];
  const indicators = endpointIds.length
    ? await supabase
        .from("indicators")
        .select("id, report_id, indicator_type, raw_value, normalized_value, review_status, corroboration_level, evidence_file_id")
        .in("id", endpointIds)
    : { data: [], error: null };
  if (indicators.error) throw new ContextLoadError(`indicator listing failed: ${indicators.error.message}`);
  const indicatorRows = (indicators.data ?? []) as ContextIndicatorRow[];
  const fileIds = [...new Set(indicatorRows.map((i) => i.evidence_file_id).filter((x): x is string => Boolean(x)))];
  const evidence = fileIds.length ? await supabase.from("evidence_files").select("id, file_name").in("id", fileIds) : { data: [], error: null };
  if (evidence.error) throw new ContextLoadError(`evidence listing failed: ${evidence.error.message}`);

  const ordered = ids.map((id) => reportRows.find((r) => r.id === id)!);
  return {
    ok: true,
    reportIds: check.reportIds,
    context: buildInvestigationContext({
      viewerId,
      reports: ordered,
      relationships: relationshipRows,
      indicators: indicatorRows,
      evidence: (evidence.data ?? []) as ContextEvidenceRow[],
    }),
  };
}

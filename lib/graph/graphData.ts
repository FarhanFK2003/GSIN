// Investigation graph data fetch (Task 10.1). Server-only. Reads through the signed-in
// Analyst's RLS-scoped SSR client — never the service-role client — so the graph contains
// exactly what the Analyst may already read (reports, indicators, relationships and
// evidence METADATA). Storage paths, extracted evidence text and audit history are not
// selected; evidence opens only through the existing signed-URL action.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildGraph,
  type EvidenceRow,
  type GraphData,
  type IndicatorRow,
  type RelationshipRow,
  type ReportRow,
} from "./buildGraph";

/** MVP-scale limits per listing; hitting one marks the graph as truncated. */
export const GRAPH_LIMITS = { reports: 300, indicators: 3000, relationships: 3000, evidence: 3000 } as const;

export const GRAPH_COLUMNS = {
  reports: "id, title, created_at, analyst_id, extraction_status, matching_status",
  evidence: "id, report_id, file_name, mime_type, size_bytes",
  indicators:
    "id, report_id, indicator_type, raw_value, normalized_value, normalization_rule, extraction_method, extraction_model_id, extraction_timestamp, review_status, corroboration_level, confidence_score, evidence_file_id",
  relationships:
    "id, report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type, shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm, discovery_timestamp, review_status, corroboration_level",
} as const;

export class GraphDataError extends Error {}

export async function loadGraphData(supabase: SupabaseClient, viewerId: string): Promise<GraphData> {
  const [reports, evidence, indicators, relationships] = await Promise.all([
    supabase.from("scam_reports").select(GRAPH_COLUMNS.reports).order("created_at", { ascending: false }).limit(GRAPH_LIMITS.reports),
    supabase.from("evidence_files").select(GRAPH_COLUMNS.evidence).order("uploaded_at", { ascending: true }).limit(GRAPH_LIMITS.evidence),
    supabase.from("indicators").select(GRAPH_COLUMNS.indicators).order("created_at", { ascending: true }).limit(GRAPH_LIMITS.indicators),
    supabase
      .from("relationships")
      .select(GRAPH_COLUMNS.relationships)
      .order("discovery_timestamp", { ascending: true })
      .limit(GRAPH_LIMITS.relationships),
  ]);
  for (const [name, result] of [
    ["reports", reports],
    ["evidence", evidence],
    ["indicators", indicators],
    ["relationships", relationships],
  ] as const) {
    if (result.error) throw new GraphDataError(`graph ${name} listing failed: ${result.error.message}`);
  }
  const rows = {
    reports: (reports.data ?? []) as ReportRow[],
    evidence: (evidence.data ?? []) as EvidenceRow[],
    indicators: (indicators.data ?? []) as IndicatorRow[],
    relationships: (relationships.data ?? []) as RelationshipRow[],
  };
  return buildGraph({
    viewerId,
    ...rows,
    truncated:
      rows.reports.length >= GRAPH_LIMITS.reports ||
      rows.evidence.length >= GRAPH_LIMITS.evidence ||
      rows.indicators.length >= GRAPH_LIMITS.indicators ||
      rows.relationships.length >= GRAPH_LIMITS.relationships,
  });
}

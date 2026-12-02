// Investigation Dashboard data (Task 13.1). Server-only. Reads with the signed-in
// Analyst's RLS-scoped SSR client — no service-role client — and only columns an Analyst
// may already read (each list is a subset of the graph listings verified in
// supabase/verify/task10_graph_reads.sql). No evidence, narratives or audit data.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildDashboard,
  type Dashboard,
  type DashboardIndicatorRow,
  type DashboardRelationshipRow,
  type DashboardReportRow,
} from "./buildDashboard";

export const DASHBOARD_LIMITS = { reports: 300, indicators: 3000, relationships: 3000 } as const;

export const DASHBOARD_COLUMNS = {
  reports: "id, title, created_at, analyst_id, extraction_status, matching_status",
  indicators: "id, report_id, indicator_type, raw_value, normalized_value, review_status, corroboration_level",
  relationships:
    "id, report_a_id, report_b_id, relationship_type, shared_normalized_value, similarity_score, discovery_timestamp, review_status, corroboration_level",
} as const;

export class DashboardDataError extends Error {}

export async function loadDashboard(supabase: SupabaseClient, viewerId: string): Promise<Dashboard> {
  const [reports, indicators, relationships] = await Promise.all([
    supabase.from("scam_reports").select(DASHBOARD_COLUMNS.reports).order("created_at", { ascending: false }).limit(DASHBOARD_LIMITS.reports),
    supabase.from("indicators").select(DASHBOARD_COLUMNS.indicators).order("created_at", { ascending: true }).limit(DASHBOARD_LIMITS.indicators),
    supabase
      .from("relationships")
      .select(DASHBOARD_COLUMNS.relationships)
      .order("discovery_timestamp", { ascending: false })
      .limit(DASHBOARD_LIMITS.relationships),
  ]);
  for (const [name, result] of [
    ["reports", reports],
    ["indicators", indicators],
    ["relationships", relationships],
  ] as const) {
    if (result.error) throw new DashboardDataError(`dashboard ${name} listing failed: ${result.error.message}`);
  }
  const rows = {
    reports: (reports.data ?? []) as DashboardReportRow[],
    indicators: (indicators.data ?? []) as DashboardIndicatorRow[],
    relationships: (relationships.data ?? []) as DashboardRelationshipRow[],
  };
  return buildDashboard({
    viewerId,
    ...rows,
    truncated:
      rows.reports.length >= DASHBOARD_LIMITS.reports ||
      rows.indicators.length >= DASHBOARD_LIMITS.indicators ||
      rows.relationships.length >= DASHBOARD_LIMITS.relationships,
  });
}

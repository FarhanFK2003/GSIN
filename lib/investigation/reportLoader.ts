// Loads a stored investigation report through the signed-in Analyst's RLS client (all
// Analysts may read investigation reports; only the service role writes them). Server-only.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReportView } from "./reportView";

export class ReportLoadError extends Error {}

export async function loadInvestigationReport(supabase: SupabaseClient, id: string, viewerId: string): Promise<ReportView | null> {
  const { data: report, error } = await supabase
    .from("investigation_reports")
    .select("id, created_by_analyst_id, title, summary_text, cited_indicator_ids, cited_report_ids, disclaimer, generated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new ReportLoadError(`investigation report lookup failed: ${error.message}`);
  if (!report) return null;

  const sources = await supabase.from("investigation_report_sources").select("scam_report_id").eq("investigation_report_id", id);
  if (sources.error) throw new ReportLoadError(`source lookup failed: ${sources.error.message}`);
  const sourceIds = ((sources.data ?? []) as { scam_report_id: string }[]).map((s) => s.scam_report_id);
  const cited = (report.cited_indicator_ids ?? []) as string[];

  const [reports, indicators, relationships] = await Promise.all([
    sourceIds.length ? supabase.from("scam_reports").select("id, title, created_at").in("id", sourceIds) : Promise.resolve({ data: [], error: null }),
    cited.length
      ? supabase.from("indicators").select("id, report_id, indicator_type, raw_value, normalized_value, corroboration_level, review_status").in("id", cited)
      : Promise.resolve({ data: [], error: null }),
    sourceIds.length
      ? supabase
          .from("relationships")
          .select("id, report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type, shared_normalized_value, similarity_score, review_status, corroboration_level")
          .in("report_a_id", sourceIds)
          .in("report_b_id", sourceIds)
          .limit(500)
      : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of [reports, indicators, relationships]) {
    if (result.error) throw new ReportLoadError(`report detail lookup failed: ${result.error.message}`);
  }
  const reportRows = (reports.data ?? []) as { id: string; title: string; created_at: string }[];
  type IndicatorRow = { id: string; report_id: string; indicator_type: string; raw_value: string; normalized_value: string | null; corroboration_level: string; review_status: string };
  type RelationshipRow = {
    id: string;
    report_a_id: string;
    report_b_id: string;
    indicator_a_id: string;
    indicator_b_id: string;
    relationship_type: "exact_match" | "similarity_lead";
    shared_normalized_value: string;
    similarity_score: number;
    review_status: string;
    corroboration_level: string;
  };

  return {
    report: {
      id: report.id as string,
      title: report.title as string,
      summary: report.summary_text as string,
      disclaimer: report.disclaimer as string,
      generatedAt: report.generated_at as string,
      createdBy: report.created_by_analyst_id === viewerId ? "you" : `analyst ${String(report.created_by_analyst_id).slice(0, 8)}`,
      citedReportIds: (report.cited_report_ids ?? []) as string[],
      citedIndicatorIds: cited,
    },
    sources: sourceIds
      .map((sid) => reportRows.find((r) => r.id === sid))
      .filter((r): r is { id: string; title: string; created_at: string } => Boolean(r))
      .map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at })),
    indicators: cited
      .map((cid) => ((indicators.data ?? []) as IndicatorRow[]).find((i) => i.id === cid))
      .filter((i): i is IndicatorRow => Boolean(i))
      .map((i) => ({
        id: i.id,
        reportId: i.report_id,
        type: i.indicator_type,
        rawValue: i.raw_value,
        normalizedValue: i.normalized_value,
        corroborationLevel: i.corroboration_level,
        reviewStatus: i.review_status,
      })),
    relationships: ((relationships.data ?? []) as RelationshipRow[]).map((r) => ({
      id: r.id,
      reportAId: r.report_a_id,
      reportBId: r.report_b_id,
      indicatorAId: r.indicator_a_id,
      indicatorBId: r.indicator_b_id,
      type: r.relationship_type,
      sharedValue: r.shared_normalized_value,
      similarityScore: r.similarity_score,
      reviewStatus: r.review_status,
      corroborationLevel: r.corroboration_level,
    })),
  };
}

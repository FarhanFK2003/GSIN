import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AppHeader } from "@/app/_components/app-header";
import { EvidenceViewer } from "@/app/_components/evidence-viewer";
import { explainCorroboration, type ViewIndependenceRow, type ViewIndicator } from "@/lib/matching/corroborationView";
import { MAX_EVIDENCE_FILES_PER_REPORT } from "@/lib/storage/fileValidation";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";
import { AddEvidence } from "./add-evidence";
import { IndicatorPanel, type IndicatorRow } from "./indicator-panel";
import { RelationshipPanel, type RelationshipRow } from "./relationship-panel";
import { RetryExtractionButton } from "./retry-extraction-button";

export const metadata: Metadata = { title: "Report — GSIN" };
// "Add evidence" finalization runs in Server Actions invoked from this page.
export const maxDuration = 60;

interface EvidenceRow {
  id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  content_hash: string;
  extraction_status: string;
  extraction_error: string | null;
  extraction_path: string | null;
  uploaded_at: string;
}

const EXTRACTION_PATH_LABELS: Record<string, string> = {
  direct_text: "Direct text",
  pdf_text_layer: "PDF text layer",
  vlm_image: "AI image transcription",
};

function statusBadge(row: EvidenceRow) {
  if (row.extraction_status === "succeeded") {
    return <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">Text extracted</span>;
  }
  if (row.extraction_status === "failed") {
    return <span className="rounded bg-rose-500/15 px-2 py-0.5 text-xs text-rose-300">Extraction failed</span>;
  }
  return (
    <span className="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
      {row.extraction_path === "vlm_image" ? "Awaiting AI transcription" : "Pending"}
    </span>
  );
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, supabase } = await requireAnalystForPage(`/reports/${encodeURIComponent(id)}`);
  if (!z.string().uuid().safeParse(id).success) notFound();

  // RLS-scoped reads as the signed-in Analyst.
  const [{ data: report }, { data: evidence }, { data: indicators }, { data: relationships }] = await Promise.all([
    supabase
      .from("scam_reports")
      .select(
        "id, analyst_id, title, description, status, manual_urls, manual_phones, created_at, extraction_status, extraction_error, extraction_updated_at, matching_status, matching_error",
      )
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("evidence_files")
      .select(
        "id, file_name, mime_type, size_bytes, content_hash, extraction_status, extraction_error, extraction_path, uploaded_at",
      )
      .eq("report_id", id)
      .order("uploaded_at", { ascending: true }),
    supabase
      .from("indicators")
      .select(
        "id, indicator_type, raw_value, original_extraction_value, normalized_value, normalization_rule, extraction_method, extraction_model_id, extraction_timestamp, review_status, corroboration_level, confidence_score, evidence_file_id",
      )
      .eq("report_id", id)
      .order("indicator_type", { ascending: true })
      .order("created_at", { ascending: true }),
    // id is a validated UUID (checked above), so it is safe in the filter string.
    supabase
      .from("relationships")
      .select(
        "id, report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type, shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm, discovery_timestamp, review_status, corroboration_level",
      )
      .or(`report_a_id.eq.${id},report_b_id.eq.${id}`)
      .order("discovery_timestamp", { ascending: false })
      .limit(200),
  ]);

  if (!report) notFound();

  // Task 8: corroboration explanation, from RLS-readable rows only.
  const indicatorRows = (indicators ?? []) as IndicatorRow[];
  const relationshipRows = (relationships ?? []) as RelationshipRow[];
  const ownIds = new Set(indicatorRows.map((i) => i.id));
  const counterpartIds = [
    ...new Set(relationshipRows.flatMap((r) => [r.indicator_a_id, r.indicator_b_id]).filter((x) => !ownIds.has(x))),
  ];
  const otherReportIds = [
    ...new Set(relationshipRows.flatMap((r) => [r.report_a_id, r.report_b_id]).filter((x) => x !== id)),
  ];
  const [{ data: supporters }, { data: checks }, { data: otherReports }] = await Promise.all([
    counterpartIds.length
      ? supabase.from("indicators").select("id, normalized_value, evidence_file_id, corroboration_level").in("id", counterpartIds)
      : Promise.resolve({ data: [] }),
    ownIds.size
      ? supabase
          .from("indicator_corroboration_evidence")
          .select("indicator_id, supporting_indicator_id, is_independent, independence_failure_reason")
          .in("indicator_id", [...ownIds])
      : Promise.resolve({ data: [] }),
    otherReportIds.length
      ? supabase.from("scam_reports").select("id, analyst_id").in("id", otherReportIds)
      : Promise.resolve({ data: [] }),
  ]);
  const checkRows = (checks ?? []) as ViewIndependenceRow[];
  const corroboration = explainCorroboration(
    indicatorRows as unknown as ViewIndicator[],
    (supporters ?? []) as ViewIndicator[],
    relationshipRows,
    checkRows,
  );
  const authoredOther = new Set(
    ((otherReports ?? []) as { id: string; analyst_id: string }[]).filter((r) => r.analyst_id === user.id).map((r) => r.id),
  );
  const involvedRelationshipIds = new Set(
    relationshipRows
      .filter((r) => report.analyst_id === user.id || authoredOther.has(r.report_a_id) || authoredOther.has(r.report_b_id))
      .map((r) => r.id),
  );
  const independence = new Map<string, { isIndependent: boolean; reason: string | null }>();
  for (const r of relationshipRows) {
    const [own, other] = ownIds.has(r.indicator_a_id) ? [r.indicator_a_id, r.indicator_b_id] : [r.indicator_b_id, r.indicator_a_id];
    const row = checkRows.find((c) => c.indicator_id === own && c.supporting_indicator_id === other);
    if (row) independence.set(r.id, { isIndependent: row.is_independent, reason: row.independence_failure_reason });
  }
  const evidenceRows = (evidence ?? []) as EvidenceRow[];
  const manualUrls = (report.manual_urls ?? []) as string[];
  const manualPhones = (report.manual_phones ?? []) as string[];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AppHeader email={user.email} />
      <main className="mx-auto max-w-4xl px-4 py-10">
        <p className="text-xs uppercase tracking-wider text-slate-500">Scam report</p>
        <h1 className="mt-1 break-words text-2xl font-semibold text-white">{report.title}</h1>
        <p className="mt-2 text-xs text-slate-500">
          Submitted {new Date(report.created_at).toLocaleString("en-US", { timeZone: "UTC" })} UTC ·{" "}
          {report.analyst_id === user.id ? "by you" : `by analyst ${String(report.analyst_id).slice(0, 8)}`}
        </p>

        <section className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">Description</h2>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-200">
            {report.description}
          </p>
        </section>

        {manualUrls.length > 0 || manualPhones.length > 0 ? (
          <section className="mt-8 grid gap-6 sm:grid-cols-2">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">Entered URLs</h2>
              <ul className="mt-2 space-y-1 font-mono text-sm text-slate-200">
                {manualUrls.length ? manualUrls.map((u, i) => <li key={i} className="break-all">{u}</li>) : <li className="text-slate-500">None</li>}
              </ul>
            </div>
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">Entered phone numbers</h2>
              <ul className="mt-2 space-y-1 font-mono text-sm text-slate-200">
                {manualPhones.length ? manualPhones.map((p, i) => <li key={i}>{p}</li>) : <li className="text-slate-500">None</li>}
              </ul>
            </div>
          </section>
        ) : null}

        <section className="mt-10">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Evidence ({evidenceRows.length})
          </h2>
          {evidenceRows.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No evidence files were attached to this report.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {evidenceRows.map((row) => (
                <li key={row.id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white" title={row.file_name}>
                        {row.file_name}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {row.mime_type ?? "unknown type"} · {formatBytes(row.size_bytes)} ·{" "}
                        {EXTRACTION_PATH_LABELS[row.extraction_path ?? ""] ?? "—"}
                      </p>
                      <p className="mt-1 font-mono text-xs text-slate-500" title={row.content_hash}>
                        SHA-256 {row.content_hash.slice(0, 16)}…
                      </p>
                    </div>
                    {statusBadge(row)}
                  </div>
                  {row.extraction_status === "failed" && row.extraction_error ? (
                    <p className="mt-2 text-xs text-rose-300">{row.extraction_error}</p>
                  ) : null}
                  <div className="mt-3">
                    <EvidenceViewer
                      evidenceFileId={row.id}
                      fileName={row.file_name}
                      mimeType={row.mime_type ?? ""}
                    />
                  </div>
                  {report.analyst_id === user.id &&
                  row.extraction_status === "pending" &&
                  row.extraction_path !== "vlm_image" ? (
                    <div className="mt-2">
                      <RetryExtractionButton evidenceFileId={row.id} />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {report.analyst_id === user.id && evidenceRows.length < MAX_EVIDENCE_FILES_PER_REPORT ? (
            <div className="mt-4">
              <AddEvidence reportId={report.id} remainingSlots={MAX_EVIDENCE_FILES_PER_REPORT - evidenceRows.length} />
            </div>
          ) : null}
        </section>

        <IndicatorPanel
          reportId={report.id}
          isOwner={report.analyst_id === user.id}
          extractionStatus={report.extraction_status}
          extractionError={report.extraction_error}
          extractionUpdatedAt={report.extraction_updated_at}
          indicators={indicatorRows}
          corroboration={corroboration}
          evidence={evidenceRows.map((row) => ({ id: row.id, name: row.file_name }))}
        />

        <RelationshipPanel
          reportId={report.id}
          isOwner={report.analyst_id === user.id}
          matchingStatus={report.matching_status}
          matchingError={report.matching_error}
          relationships={relationshipRows}
          involvedRelationshipIds={involvedRelationshipIds}
          independence={independence}
        />
      </main>
    </div>
  );
}

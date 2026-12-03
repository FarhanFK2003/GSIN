"use client";

// Detail panel and evidence inspection (Task 10.3). Shows the selected report, indicator
// or relationship with its source report(s), corroboration level and supporting evidence.
// Evidence opens only through the existing EvidenceViewer → getEvidenceSignedUrl flow
// (short-lived signed URL requested on demand; no storage path or public URL here).
import Link from "next/link";
import { EvidenceViewer } from "@/app/_components/evidence-viewer";
import { INDICATOR_TYPE_LABELS } from "@/app/reports/[id]/indicator-labels";
import { POTENTIAL_LEAD_LABEL, type GraphData, type GraphEvidence, type GraphIndicator, type GraphReport } from "@/lib/graph/buildGraph";
import type { Selection } from "@/lib/graph/cyGraph";
import { LEVEL_LABELS, relationshipLevelLabel } from "@/lib/matching/corroborationView";

const utc = (iso: string) => `${new Date(iso).toLocaleString("en-US", { timeZone: "UTC" })} UTC`;

export function DetailPanel({ graph, selection }: { graph: GraphData; selection: Selection }) {
  const reports = new Map(graph.reports.map((r) => [r.id, r]));
  const indicators = new Map(graph.indicators.map((i) => [i.id, i]));
  const evidence = new Map(graph.evidence.map((e) => [e.id, e]));

  let body: React.ReactNode;
  if (!selection) {
    body = <p className="text-sm text-slate-400">Select a report, indicator or relationship to see its details and evidence.</p>;
  } else if (selection.kind === "report") {
    const report = reports.get(selection.id);
    body = report ? <ReportDetails report={report} graph={graph} /> : <Missing />;
  } else if (selection.kind === "indicator") {
    const indicator = indicators.get(selection.id);
    body = indicator ? (
      <IndicatorDetails indicator={indicator} report={reports.get(indicator.reportId)} evidence={evidence} graph={graph} />
    ) : (
      <Missing />
    );
  } else {
    const rel = graph.relationships.find((r) => r.id === selection.id);
    const a = rel ? indicators.get(rel.indicatorAId) : undefined;
    const b = rel ? indicators.get(rel.indicatorBId) : undefined;
    body =
      rel && a && b ? (
        <div className="space-y-4">
          {rel.type === "similarity_lead" ? (
            <p role="note" className="rounded-md border border-dashed border-sky-500/60 bg-sky-500/10 px-3 py-2 text-sm font-semibold text-sky-200">
              {POTENTIAL_LEAD_LABEL}
            </p>
          ) : null}
          {rel.reviewStatus === "needs_review" ? (
            <p role="note" className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
              Needs review — this relationship no longer satisfies its matching rule and is not counted as evidence.
            </p>
          ) : null}
          <div>
            <h2 className="text-base font-semibold text-white">
              {rel.type === "exact_match" ? "Exact match" : "Similarity lead"}
            </h2>
            <Field label="Shared value">
              <span className="break-all font-mono">{rel.sharedNormalizedValue}</span>
            </Field>
            <Field label="Match method">
              {rel.type === "exact_match"
                ? `Identical normalized values (rule ${rel.normalizationRule})`
                : `Similarity algorithm ${rel.similarityAlgorithm}, score ${rel.similarityScore.toFixed(2)}`}
            </Field>
            <Field label="Discovered">{utc(rel.discoveryTimestamp)}</Field>
            <Field label="Corroboration level">{relationshipLevelLabel(rel.type, rel.corroborationLevel)}</Field>
            <Field label="Review status">{rel.reviewStatus}</Field>
          </div>
          <SharedIndicator title="Indicator A" indicator={a} report={reports.get(rel.reportAId)} evidence={evidence} />
          <SharedIndicator title="Indicator B" indicator={b} report={reports.get(rel.reportBId)} evidence={evidence} />
        </div>
      ) : (
        <Missing />
      );
  }

  return (
    <aside aria-label="Details" className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 lg:max-h-[calc(100vh-10rem)] lg:overflow-y-auto">
      {body}
    </aside>
  );
}

function Missing() {
  return <p className="text-sm text-slate-400">This item is no longer available. Reload the graph.</p>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="mt-1 text-xs text-slate-400">
      <span className="text-slate-500">{label}: </span>
      <span className="text-slate-200">{children}</span>
    </p>
  );
}

function ReportLink({ report }: { report?: GraphReport }) {
  if (!report) return <span className="text-slate-500">Source report not available</span>;
  return (
    <Link href={`/reports/${report.id}`} className="text-sky-300 underline">
      {report.title}
    </Link>
  );
}

function author(report: GraphReport, viewerId: string) {
  return report.analystId === viewerId ? "you" : `analyst ${report.analystId.slice(0, 8)}`;
}

function EvidenceItem({ file }: { file: GraphEvidence }) {
  return (
    <li className="rounded border border-slate-800 p-2">
      <p className="truncate text-xs text-slate-300" title={file.fileName}>
        {file.fileName}
      </p>
      <div className="mt-1">
        <EvidenceViewer evidenceFileId={file.id} fileName={file.fileName} mimeType={file.mimeType ?? ""} />
      </div>
    </li>
  );
}

function SourceEvidence({ indicator, evidence }: { indicator: GraphIndicator; evidence: Map<string, GraphEvidence> }) {
  const file = indicator.evidenceFileId ? evidence.get(indicator.evidenceFileId) : undefined;
  if (!file) {
    return (
      <p className="mt-1 text-xs text-slate-500">
        Source: {indicator.extractionMethod === "manual_entry" ? "manual entry" : "report text"} (no evidence file)
      </p>
    );
  }
  return (
    <ul className="mt-1">
      <EvidenceItem file={file} />
    </ul>
  );
}

function ReportDetails({ report, graph }: { report: GraphReport; graph: GraphData }) {
  const files = graph.evidence.filter((e) => e.reportId === report.id);
  const count = graph.indicators.filter((i) => i.reportId === report.id).length;
  return (
    <div>
      <p className="text-xs uppercase tracking-wider text-slate-500">Scam report</p>
      <h2 className="mt-1 break-words text-base font-semibold text-white">
        <ReportLink report={report} />
      </h2>
      <Field label="Submitted">
        {utc(report.createdAt)} by {author(report, graph.viewerId)}
      </Field>
      <Field label="Indicators">{count}</Field>
      <Field label="Extraction / matching">
        {report.extractionStatus} / {report.matchingStatus}
      </Field>
      <h3 className="mt-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Evidence ({files.length})</h3>
      {files.length === 0 ? (
        <p className="mt-1 text-xs text-slate-500">No evidence files.</p>
      ) : (
        <ul className="mt-1 space-y-2">
          {files.map((f) => (
            <EvidenceItem key={f.id} file={f} />
          ))}
        </ul>
      )}
    </div>
  );
}

function IndicatorDetails({
  indicator,
  report,
  evidence,
  graph,
}: {
  indicator: GraphIndicator;
  report?: GraphReport;
  evidence: Map<string, GraphEvidence>;
  graph: GraphData;
}) {
  const related = graph.relationships.filter((r) => r.indicatorAId === indicator.id || r.indicatorBId === indicator.id);
  return (
    <div>
      <p className="text-xs uppercase tracking-wider text-slate-500">{INDICATOR_TYPE_LABELS[indicator.type] ?? indicator.type}</p>
      <h2 className="mt-1 break-all font-mono text-sm text-white">{indicator.rawValue}</h2>
      <StatusNotes indicator={indicator} />
      <Field label="Normalized">
        {indicator.normalizedValue !== null ? (
          <span className="break-all font-mono">
            {indicator.normalizedValue} ({indicator.normalizationRule})
          </span>
        ) : (
          `not normalized (${indicator.normalizationRule})`
        )}
      </Field>
      <Field label="Corroboration level">{LEVEL_LABELS[indicator.corroborationLevel] ?? indicator.corroborationLevel}</Field>
      <Field label="Review status">{indicator.reviewStatus}</Field>
      <Field label="Extracted">
        {indicator.extractionMethod === "manual_entry" ? "manual entry" : `AI (${indicator.extractionModelId ?? indicator.extractionMethod})`},{" "}
        {utc(indicator.extractionTimestamp)}
        {indicator.confidenceScore !== null ? `, confidence ${Math.round(indicator.confidenceScore * 100)}%` : ""}
      </Field>
      <Field label="Source report">
        <ReportLink report={report} />
      </Field>
      <Field label="Relationships">{related.length}</Field>
      <h3 className="mt-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Supporting evidence</h3>
      <SourceEvidence indicator={indicator} evidence={evidence} />
    </div>
  );
}

function StatusNotes({ indicator }: { indicator: GraphIndicator }) {
  return (
    <>
      {indicator.corroborationLevel === "disputed" || indicator.corroborationLevel === "invalidated" ? (
        <p className="mt-2 rounded border border-rose-500/50 bg-rose-500/10 px-2 py-1 text-xs text-rose-200">
          {indicator.corroborationLevel === "disputed" ? "Disputed by an Analyst." : "Invalidated by an Analyst."}
        </p>
      ) : null}
      {indicator.reviewStatus === "flagged" ? (
        <p className="mt-2 rounded border border-dashed border-amber-500/60 px-2 py-1 text-xs text-amber-200">Flagged for review.</p>
      ) : null}
    </>
  );
}

function SharedIndicator({
  title,
  indicator,
  report,
  evidence,
}: {
  title: string;
  indicator: GraphIndicator;
  report?: GraphReport;
  evidence: Map<string, GraphEvidence>;
}) {
  return (
    <section className="rounded border border-slate-800 p-3">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
        {title} · {INDICATOR_TYPE_LABELS[indicator.type] ?? indicator.type}
      </h3>
      <p className="mt-1 break-all font-mono text-sm text-white">{indicator.rawValue}</p>
      <StatusNotes indicator={indicator} />
      <Field label="Normalized">
        <span className="break-all font-mono">{indicator.normalizedValue ?? "—"}</span>
      </Field>
      <Field label="Corroboration level">{LEVEL_LABELS[indicator.corroborationLevel] ?? indicator.corroborationLevel}</Field>
      <Field label="Source report">
        <ReportLink report={report} />
      </Field>
      <SourceEvidence indicator={indicator} evidence={evidence} />
    </section>
  );
}

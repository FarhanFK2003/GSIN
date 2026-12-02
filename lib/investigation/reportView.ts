// Investigation report view model (Task 14.2): pure helpers for display and download.
// The summary is AI-written plain text; it is never rendered as HTML. Citation markers are
// turned into references to the stored source reports / indicators; markers that do not
// resolve are shown as "unresolved" rather than dropped.
import { CITATION_REGEX } from "./citations";
import { indicatorStatus, relationshipStatus } from "./investigationContext";

export interface ReportViewReport {
  id: string;
  title: string;
  summary: string;
  disclaimer: string;
  generatedAt: string;
  createdBy: string;
  citedReportIds: string[];
  citedIndicatorIds: string[];
}
export interface ReportViewSource {
  id: string;
  title: string;
  createdAt: string;
}
export interface ReportViewIndicator {
  id: string;
  reportId: string;
  type: string;
  rawValue: string;
  normalizedValue: string | null;
  corroborationLevel: string;
  reviewStatus: string;
}
export interface ReportViewRelationship {
  id: string;
  reportAId: string;
  reportBId: string;
  indicatorAId: string;
  indicatorBId: string;
  type: "exact_match" | "similarity_lead";
  sharedValue: string;
  similarityScore: number;
  reviewStatus: string;
  corroborationLevel: string;
}
export interface ReportView {
  report: ReportViewReport;
  sources: ReportViewSource[];
  indicators: ReportViewIndicator[];
  relationships: ReportViewRelationship[];
}

export type SummarySegment =
  | { kind: "text"; text: string }
  | { kind: "report"; id: string; label: string; resolved: boolean }
  | { kind: "indicator"; id: string; label: string; resolved: boolean };

export function summarySegments(view: ReportView): SummarySegment[] {
  const reports = new Map(view.sources.map((s) => [s.id, s]));
  const indicators = new Map(view.indicators.map((i) => [i.id, i]));
  const segments: SummarySegment[] = [];
  let last = 0;
  for (const match of view.report.summary.matchAll(CITATION_REGEX)) {
    const start = match.index ?? 0;
    if (start > last) segments.push({ kind: "text", text: view.report.summary.slice(last, start) });
    const id = match[2].toLowerCase();
    if (match[1].toLowerCase() === "report") {
      const r = reports.get(id);
      segments.push({ kind: "report", id, label: r ? r.title : "unresolved report", resolved: Boolean(r) });
    } else {
      const i = indicators.get(id);
      segments.push({ kind: "indicator", id, label: i ? (i.normalizedValue ?? i.rawValue) : "unresolved indicator", resolved: Boolean(i) });
    }
    last = start + match[0].length;
  }
  if (last < view.report.summary.length) segments.push({ kind: "text", text: view.report.summary.slice(last) });
  return segments;
}

export function relationshipLabel(r: ReportViewRelationship): string {
  return relationshipStatus({
    relationship_type: r.type,
    review_status: r.reviewStatus,
    corroboration_level: r.corroborationLevel,
    similarity_score: r.similarityScore,
  });
}

export function indicatorLabel(i: ReportViewIndicator): string {
  return indicatorStatus({ corroboration_level: i.corroborationLevel, review_status: i.reviewStatus });
}

/** Markdown download: disclaimer first, then summary with readable references and sources. */
export function toMarkdown(view: ReportView): string {
  const sourceIndex = new Map(view.sources.map((s, n) => [s.id, n + 1]));
  const indicatorIndex = new Map(view.indicators.map((i, n) => [i.id, n + 1]));
  const summary = summarySegments(view)
    .map((s) =>
      s.kind === "text"
        ? s.text
        : s.kind === "report"
          ? `[R${sourceIndex.get(s.id) ?? "?"}]`
          : `[I${indicatorIndex.get(s.id) ?? "?"}]`,
    )
    .join("");
  const titles = new Map(view.sources.map((s) => [s.id, s.title]));
  const lines = [
    `# ${view.report.title}`,
    "",
    `> **Disclaimer.** ${view.report.disclaimer}`,
    "",
    `Generated ${view.report.generatedAt} by ${view.report.createdBy}. Report id: ${view.report.id}`,
    "",
    "## Summary",
    "",
    summary,
    "",
    "## Source reports",
    "",
    ...view.sources.map((s, n) => `- [R${n + 1}] ${s.title} (${s.id})`),
    "",
    "## Cited indicators",
    "",
    ...view.indicators.map(
      (i, n) => `- [I${n + 1}] ${i.type}: ${i.normalizedValue ?? i.rawValue} — ${indicatorLabel(i)} — from "${titles.get(i.reportId) ?? i.reportId}"`,
    ),
    "",
    "## Relationships between the source reports (current status)",
    "",
    ...view.relationships.map(
      (r) => `- ${titles.get(r.reportAId) ?? r.reportAId} ↔ ${titles.get(r.reportBId) ?? r.reportBId}: ${r.sharedValue} — ${relationshipLabel(r)}`,
    ),
    "",
  ];
  return lines.join("\n");
}

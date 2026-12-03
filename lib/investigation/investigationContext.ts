// What an investigation summary may be based on (Task 14). Pure. Built only from the
// selected reports, the relationships BETWEEN them and the indicators those relationships
// connect — all read through the requesting Analyst's RLS client. Every item carries an
// explicit status label so the model cannot mistake a lead or a stale relationship for a
// confirmed fact.
import { isLinking } from "@/lib/dashboard/buildDashboard";

export interface ContextReportRow {
  id: string;
  title: string;
  description: string;
  created_at: string;
  analyst_id: string;
}
export interface ContextRelationshipRow {
  id: string;
  report_a_id: string;
  report_b_id: string;
  indicator_a_id: string;
  indicator_b_id: string;
  relationship_type: "exact_match" | "similarity_lead";
  shared_normalized_value: string;
  similarity_score: number;
  similarity_algorithm: string | null;
  normalization_rule: string | null;
  review_status: string;
  corroboration_level: string;
}
export interface ContextIndicatorRow {
  id: string;
  report_id: string;
  indicator_type: string;
  raw_value: string;
  normalized_value: string | null;
  review_status: string;
  corroboration_level: string;
  evidence_file_id: string | null;
}
export interface ContextEvidenceRow {
  id: string;
  file_name: string;
}

export interface InvestigationContext {
  reports: { id: string; title: string; description: string; submitted: string }[];
  relationships: {
    id: string;
    reportA: string;
    reportB: string;
    indicatorA: string;
    indicatorB: string;
    sharedValue: string;
    status: string;
    countsAsEvidence: boolean;
  }[];
  indicators: { id: string; report: string; type: string; value: string; normalized: string | null; status: string; evidence: string | null }[];
  sharedIndicatorIds: string[];
}

export const CONTEXT_LIMITS = { descriptionChars: 1500, relationships: 300 } as const;

export function relationshipStatus(r: Pick<ContextRelationshipRow, "relationship_type" | "review_status" | "corroboration_level" | "similarity_score">): string {
  if (r.review_status === "needs_review") return "NEEDS REVIEW — no longer satisfies its matching rule; not evidence";
  if (r.corroboration_level === "invalidated") return "INVALIDATED by an Analyst — not evidence";
  if (r.corroboration_level === "disputed") return "DISPUTED by an Analyst — contested, not evidence";
  if (r.relationship_type === "similarity_lead") {
    const reviewed = r.corroboration_level === "human-reviewed" ? "reviewed by an Analyst, still " : "";
    return `POTENTIAL LEAD — similar but not identical values (score ${r.similarity_score.toFixed(2)}); ${reviewed}unconfirmed`;
  }
  if (r.corroboration_level === "human-reviewed") return "EXACT MATCH of normalized values — reviewed by an Analyst";
  return "EXACT MATCH of normalized values";
}

export function indicatorStatus(i: Pick<ContextIndicatorRow, "corroboration_level" | "review_status">): string {
  const level =
    {
      corroborated: "corroborated by independent evidence (automated)",
      "human-reviewed": "confirmed by Analyst review",
      disputed: "DISPUTED by an Analyst",
      invalidated: "INVALIDATED by an Analyst",
    }[i.corroboration_level] ?? "unverified";
  return i.review_status === "flagged" ? `${level}; flagged for review` : level;
}

export function buildInvestigationContext(input: {
  viewerId: string;
  reports: ContextReportRow[];
  relationships: ContextRelationshipRow[];
  indicators: ContextIndicatorRow[];
  evidence: ContextEvidenceRow[];
}): InvestigationContext {
  const selected = new Set(input.reports.map((r) => r.id));
  const relationships = input.relationships
    .filter((r) => selected.has(r.report_a_id) && selected.has(r.report_b_id))
    .slice(0, CONTEXT_LIMITS.relationships);
  const endpointIds = new Set(relationships.flatMap((r) => [r.indicator_a_id, r.indicator_b_id]));
  const shared = new Set(relationships.filter(isLinking).flatMap((r) => [r.indicator_a_id, r.indicator_b_id]));
  const files = new Map(input.evidence.map((e) => [e.id, e.file_name]));

  return {
    reports: input.reports.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description.slice(0, CONTEXT_LIMITS.descriptionChars),
      submitted: `${r.created_at.slice(0, 10)} by ${r.analyst_id === input.viewerId ? "the requesting Analyst" : "another Analyst"}`,
    })),
    relationships: relationships.map((r) => ({
      id: r.id,
      reportA: r.report_a_id,
      reportB: r.report_b_id,
      indicatorA: r.indicator_a_id,
      indicatorB: r.indicator_b_id,
      sharedValue: r.shared_normalized_value,
      status: relationshipStatus(r),
      countsAsEvidence: isLinking(r),
    })),
    indicators: input.indicators
      .filter((i) => endpointIds.has(i.id) && selected.has(i.report_id))
      .map((i) => ({
        id: i.id,
        report: i.report_id,
        type: i.indicator_type,
        value: i.raw_value,
        normalized: i.normalized_value,
        status: indicatorStatus(i),
        evidence: i.evidence_file_id ? (files.get(i.evidence_file_id) ?? null) : null,
      })),
    sharedIndicatorIds: [...shared].filter((id) => input.indicators.some((i) => i.id === id)),
  };
}

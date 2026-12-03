// Investigation graph data model (Task 10.1). Pure: turns rows the signed-in Analyst may
// read (RLS) into graph data. No storage paths, extracted evidence text or other
// privileged fields are ever part of the model.
//
//   nodes  report:<id>      one per scam report
//          indicator:<id>   one per indicator, grouped by category (indicator_type)
//   edges  rel:<id>         one per relationship, between the two shared indicators
//          has:<id>         structural report → indicator membership (not selectable)

export const INDICATOR_CATEGORIES = [
  "url",
  "phone_number",
  "social_media_account",
  "company_identity",
  "crypto_wallet_address",
] as const;
export type IndicatorCategory = (typeof INDICATOR_CATEGORIES)[number];

export interface GraphReport {
  id: string;
  title: string;
  createdAt: string;
  analystId: string;
  extractionStatus: string;
  matchingStatus: string;
}

export interface GraphEvidence {
  id: string;
  reportId: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
}

export interface GraphIndicator {
  id: string;
  reportId: string;
  type: IndicatorCategory;
  rawValue: string;
  normalizedValue: string | null;
  normalizationRule: string;
  extractionMethod: string;
  extractionModelId: string | null;
  extractionTimestamp: string;
  reviewStatus: string;
  corroborationLevel: string;
  confidenceScore: number | null;
  evidenceFileId: string | null;
}

export interface GraphRelationship {
  id: string;
  reportAId: string;
  reportBId: string;
  indicatorAId: string;
  indicatorBId: string;
  type: "exact_match" | "similarity_lead";
  sharedNormalizedValue: string;
  similarityScore: number;
  normalizationRule: string | null;
  similarityAlgorithm: string | null;
  discoveryTimestamp: string;
  reviewStatus: string;
  corroborationLevel: string;
}

export interface GraphData {
  viewerId: string;
  reports: GraphReport[];
  indicators: GraphIndicator[];
  relationships: GraphRelationship[];
  evidence: GraphEvidence[];
  /** A listing hit its MVP limit; the graph shows a subset. */
  truncated: boolean;
  /** Relationships omitted because an endpoint was not loaded. */
  omittedRelationships: number;
}

// ---- Rows as read through RLS ----------------------------------------------------------
export interface ReportRow {
  id: string;
  title: string;
  created_at: string;
  analyst_id: string;
  extraction_status: string;
  matching_status: string;
}
export interface EvidenceRow {
  id: string;
  report_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
}
export interface IndicatorRow {
  id: string;
  report_id: string;
  indicator_type: string;
  raw_value: string;
  normalized_value: string | null;
  normalization_rule: string;
  extraction_method: string;
  extraction_model_id: string | null;
  extraction_timestamp: string;
  review_status: string;
  corroboration_level: string;
  confidence_score: number | null;
  evidence_file_id: string | null;
}
export interface RelationshipRow {
  id: string;
  report_a_id: string;
  report_b_id: string;
  indicator_a_id: string;
  indicator_b_id: string;
  relationship_type: "exact_match" | "similarity_lead";
  shared_normalized_value: string;
  similarity_score: number;
  normalization_rule: string | null;
  similarity_algorithm: string | null;
  discovery_timestamp: string;
  review_status: string;
  corroboration_level: string;
}

const isCategory = (t: string): t is IndicatorCategory => (INDICATOR_CATEGORIES as readonly string[]).includes(t);

export function buildGraph(input: {
  viewerId: string;
  reports: ReportRow[];
  evidence: EvidenceRow[];
  indicators: IndicatorRow[];
  relationships: RelationshipRow[];
  truncated?: boolean;
}): GraphData {
  const reports: GraphReport[] = input.reports.map((r) => ({
    id: r.id,
    title: r.title,
    createdAt: r.created_at,
    analystId: r.analyst_id,
    extractionStatus: r.extraction_status,
    matchingStatus: r.matching_status,
  }));
  const reportIds = new Set(reports.map((r) => r.id));

  const evidence: GraphEvidence[] = input.evidence
    .filter((e) => reportIds.has(e.report_id))
    .map((e) => ({ id: e.id, reportId: e.report_id, fileName: e.file_name, mimeType: e.mime_type, sizeBytes: e.size_bytes }));
  const evidenceIds = new Set(evidence.map((e) => e.id));

  const indicators: GraphIndicator[] = input.indicators
    .filter((i) => reportIds.has(i.report_id) && isCategory(i.indicator_type))
    .map((i) => ({
      id: i.id,
      reportId: i.report_id,
      type: i.indicator_type as IndicatorCategory,
      rawValue: i.raw_value,
      normalizedValue: i.normalized_value,
      normalizationRule: i.normalization_rule,
      extractionMethod: i.extraction_method,
      extractionModelId: i.extraction_model_id,
      extractionTimestamp: i.extraction_timestamp,
      reviewStatus: i.review_status,
      corroborationLevel: i.corroboration_level,
      confidenceScore: i.confidence_score,
      // Only link evidence the Analyst can actually see in this graph.
      evidenceFileId: i.evidence_file_id && evidenceIds.has(i.evidence_file_id) ? i.evidence_file_id : null,
    }));
  const indicatorIds = new Set(indicators.map((i) => i.id));

  let omittedRelationships = 0;
  const relationships: GraphRelationship[] = [];
  for (const r of input.relationships) {
    if (!indicatorIds.has(r.indicator_a_id) || !indicatorIds.has(r.indicator_b_id)) {
      omittedRelationships++;
      continue;
    }
    relationships.push({
      id: r.id,
      reportAId: r.report_a_id,
      reportBId: r.report_b_id,
      indicatorAId: r.indicator_a_id,
      indicatorBId: r.indicator_b_id,
      type: r.relationship_type,
      sharedNormalizedValue: r.shared_normalized_value,
      similarityScore: r.similarity_score,
      normalizationRule: r.normalization_rule,
      similarityAlgorithm: r.similarity_algorithm,
      discoveryTimestamp: r.discovery_timestamp,
      reviewStatus: r.review_status,
      corroborationLevel: r.corroboration_level,
    });
  }

  return {
    viewerId: input.viewerId,
    reports,
    indicators,
    relationships,
    evidence,
    truncated: Boolean(input.truncated),
    omittedRelationships,
  };
}

// ---- Visual classification (drives the Cytoscape stylesheet) ---------------------------

/** Indicator classes: category, Analyst decisions, flags and automated corroboration. */
export function indicatorClasses(i: Pick<GraphIndicator, "type" | "reviewStatus" | "corroborationLevel">): string[] {
  const classes = ["indicator", `cat-${i.type}`];
  if (i.reviewStatus === "flagged") classes.push("flagged");
  if (i.corroborationLevel === "disputed") classes.push("disputed");
  else if (i.corroborationLevel === "invalidated") classes.push("invalidated");
  else if (i.corroborationLevel === "corroborated") classes.push("corroborated");
  else if (i.corroborationLevel === "human-reviewed") classes.push("human-reviewed");
  return classes;
}

/**
 * Relationship classes. A needs_review relationship is never styled as a valid match, and
 * a similarity lead is never styled as corroborated or confirmed.
 */
export function relationshipClasses(r: Pick<GraphRelationship, "type" | "reviewStatus" | "corroborationLevel">): string[] {
  const classes = ["relationship", r.type === "exact_match" ? "exact" : "lead"];
  if (r.reviewStatus === "needs_review") classes.push("needs-review");
  if (r.corroborationLevel === "disputed") classes.push("disputed");
  else if (r.corroborationLevel === "invalidated") classes.push("invalidated");
  else if (r.corroborationLevel === "human-reviewed" && r.reviewStatus !== "needs_review" && r.type === "exact_match") classes.push("human-reviewed");
  return classes;
}

/** Short label shown on an edge. */
export function relationshipLabel(r: Pick<GraphRelationship, "type" | "reviewStatus" | "similarityScore">): string {
  if (r.reviewStatus === "needs_review") return "Needs review";
  if (r.type === "similarity_lead") return `Potential lead ${r.similarityScore.toFixed(2)}`;
  return "Exact match";
}

export const POTENTIAL_LEAD_LABEL = "Potential Lead — not a confirmed match.";

export function truncate(text: string, max = 32): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

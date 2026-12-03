// Read-side explanation of corroboration for the report page (Task 8 UI). Pure: built
// from rows the signed-in Analyst may already read (RLS). The level itself is always the
// stored corroboration_level written by the database; this only explains it.
import { isEligibleSupport, type CorroborationLevel } from "./independenceChecker";

export interface ViewIndicator {
  id: string;
  normalized_value: string | null;
  evidence_file_id: string | null;
  corroboration_level: string;
}
export interface ViewRelationship {
  id: string;
  indicator_a_id: string;
  indicator_b_id: string;
  relationship_type: "exact_match" | "similarity_lead";
  shared_normalized_value: string;
  review_status: string;
  corroboration_level: string;
}
export interface ViewIndependenceRow {
  indicator_id: string;
  supporting_indicator_id: string;
  is_independent: boolean;
  independence_failure_reason: string | null;
}

export const EXCLUSION_LABELS: Record<string, string> = {
  same_analyst: "same Analyst authored both reports",
  same_evidence_file: "same evidence file",
  duplicate_evidence_content: "identical evidence content (same SHA-256)",
  no_evidence_file: "no evidence file (manual entry or report text)",
  not_checked: "independence not checked yet — use Retry matching",
};

export interface IndicatorCorroborationView {
  independentSources: number; // independent supporters (the indicator itself is the other source)
  excluded: string[]; // reasons, deduplicated
}

export function explainCorroboration(
  indicators: ViewIndicator[],
  supporters: ViewIndicator[],
  relationships: ViewRelationship[],
  checks: ViewIndependenceRow[],
): Map<string, IndicatorCorroborationView> {
  const byId = new Map([...supporters, ...indicators].map((i) => [i.id, i]));
  const check = new Map(checks.map((c) => [`${c.indicator_id}|${c.supporting_indicator_id}`, c]));
  const out = new Map<string, IndicatorCorroborationView>();
  for (const x of indicators) {
    const view: IndicatorCorroborationView = { independentSources: 0, excluded: [] };
    for (const rel of relationships) {
      if (rel.indicator_a_id !== x.id && rel.indicator_b_id !== x.id) continue;
      const y = byId.get(rel.indicator_a_id === x.id ? rel.indicator_b_id : rel.indicator_a_id);
      if (!y) continue;
      const eligible = isEligibleSupport({
        supporter: { indicatorId: y.id, analystId: "", evidenceFileId: y.evidence_file_id, contentHash: null },
        relationshipType: rel.relationship_type,
        relationshipReviewStatus: rel.review_status,
        relationshipLevel: rel.corroboration_level as CorroborationLevel,
        supporterLevel: y.corroboration_level as CorroborationLevel,
        valuesStillMatch:
          x.normalized_value !== null &&
          x.normalized_value === rel.shared_normalized_value &&
          y.normalized_value === rel.shared_normalized_value,
      });
      if (!eligible) continue;
      if (x.evidence_file_id === null || y.evidence_file_id === null) {
        view.excluded.push("no_evidence_file");
        continue;
      }
      const row = check.get(`${x.id}|${y.id}`);
      if (!row) view.excluded.push("not_checked");
      else if (row.is_independent) view.independentSources++;
      else view.excluded.push(row.independence_failure_reason ?? "not_checked");
    }
    view.excluded = [...new Set(view.excluded)];
    out.set(x.id, view);
  }
  return out;
}

export const LEVEL_LABELS: Record<string, string> = {
  unverified: "Unverified",
  corroborated: "Corroborated (automated: independent evidence)",
  "human-reviewed": "Human-reviewed (explicit Analyst confirmation)",
  disputed: "Disputed by an Analyst",
  invalidated: "Invalidated by an Analyst",
};

/**
 * Task 16 (Requirements 4.2, 4.7, 10.1). An Analyst may review a similarity lead (approved
 * Task 8 transition table), but a lead is never presented as a confirmed connection — so its
 * `human-reviewed` level reads as reviewed, not confirmed.
 */
export const LEAD_REVIEWED_LABEL = "Reviewed by an Analyst — still a potential lead, not a confirmed match";

/** Corroboration-level label for a relationship, never presenting a similarity lead as confirmed. */
export function relationshipLevelLabel(relationshipType: string, level: string): string {
  if (relationshipType === "similarity_lead" && level === "human-reviewed") return LEAD_REVIEWED_LABEL;
  return LEVEL_LABELS[level] ?? level;
}

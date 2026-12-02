// Independence checker (Task 8.1; Requirements 4.5, 4.6). Pure rules, mirrored exactly by
// public.recalculate_indicator_corroboration — the database function is the authority that
// writes corroboration; this module documents the rules, backs the property tests and
// provides checkIndependence(a, b) over stored provenance for server code.
//
// Two evidence instances are independent only if ALL hold (each necessary, none sufficient):
//   1. different Analysts authored their reports          else "same_analyst"
//   2. different evidence files                             else "same_evidence_file"
//   3. different evidence content hashes (SHA-256)         else "duplicate_evidence_content"
// An indicator without an evidence file is never an independent evidence instance.
import type { SupabaseClient } from "@supabase/supabase-js";

export type IndependenceFailureReason = "same_analyst" | "same_evidence_file" | "duplicate_evidence_content";
export const NO_EVIDENCE_FILE = "no_evidence_file" as const;

export interface IndependenceCheckResult {
  isIndependent: boolean;
  reason?: IndependenceFailureReason | typeof NO_EVIDENCE_FILE;
}

/** Stored provenance of one evidence instance (an indicator in its report and file). */
export interface EvidenceProvenance {
  indicatorId: string;
  analystId: string;
  evidenceFileId: string | null;
  contentHash: string | null;
}

export function evaluateIndependence(a: EvidenceProvenance, b: EvidenceProvenance): IndependenceCheckResult {
  if (a.evidenceFileId === null || b.evidenceFileId === null || a.contentHash === null || b.contentHash === null) {
    return { isIndependent: false, reason: NO_EVIDENCE_FILE };
  }
  if (a.analystId === b.analystId) return { isIndependent: false, reason: "same_analyst" };
  if (a.evidenceFileId === b.evidenceFileId) return { isIndependent: false, reason: "same_evidence_file" };
  if (a.contentHash === b.contentHash) return { isIndependent: false, reason: "duplicate_evidence_content" };
  return { isIndependent: true };
}

export type CorroborationLevel = "unverified" | "corroborated" | "human-reviewed" | "disputed" | "invalidated";

export interface SupportCandidate {
  supporter: EvidenceProvenance;
  relationshipType: "exact_match" | "similarity_lead";
  relationshipReviewStatus: string; // 'active' | 'needs_review'
  relationshipLevel: CorroborationLevel;
  supporterLevel: CorroborationLevel;
  /** Both normalized values still equal the relationship's shared value. */
  valuesStillMatch: boolean;
}

/** Whether a candidate is eligible support at all (before the independence check). */
export function isEligibleSupport(c: SupportCandidate): boolean {
  return (
    c.relationshipType === "exact_match" &&
    c.relationshipReviewStatus === "active" &&
    c.relationshipLevel !== "disputed" &&
    c.relationshipLevel !== "invalidated" &&
    c.supporterLevel !== "disputed" &&
    c.supporterLevel !== "invalidated" &&
    c.valuesStillMatch
  );
}

/**
 * Model of the automated transition (mirrors the SQL function): ≥ 1 independent eligible
 * supporter → the indicator plus that supporter are two independent sources.
 * Only unverified ↔ corroborated is ever changed by the system.
 */
export function decideCorroboration(
  indicator: EvidenceProvenance,
  current: CorroborationLevel,
  candidates: SupportCandidate[],
): { level: CorroborationLevel; independentCount: number; excluded: { indicatorId: string; reason: string }[] } {
  let independentCount = 0;
  const excluded: { indicatorId: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!isEligibleSupport(c) || seen.has(c.supporter.indicatorId)) continue;
    seen.add(c.supporter.indicatorId);
    const check = evaluateIndependence(indicator, c.supporter);
    if (check.isIndependent) independentCount++;
    else excluded.push({ indicatorId: c.supporter.indicatorId, reason: check.reason! });
  }
  let level = current;
  if (current === "unverified" && independentCount >= 1) level = "corroborated";
  else if (current === "corroborated" && independentCount === 0) level = "unverified";
  return { level, independentCount, excluded };
}

/** Loads both indicators' stored provenance (service-role client) and checks independence. */
export async function checkIndependence(
  admin: SupabaseClient,
  indicatorAId: string,
  indicatorBId: string,
): Promise<IndependenceCheckResult> {
  const { data, error } = await admin
    .from("indicators")
    .select("id, evidence_file_id, scam_reports!inner(analyst_id), evidence_files(content_hash)")
    .in("id", [indicatorAId, indicatorBId]);
  if (error) throw new Error(`provenance lookup failed: ${error.message}`);
  type Row = {
    id: string;
    evidence_file_id: string | null;
    scam_reports: { analyst_id: string } | null;
    evidence_files: { content_hash: string } | null;
  };
  const rows = new Map(((data ?? []) as unknown as Row[]).map((r) => [r.id, r]));
  const toProvenance = (id: string): EvidenceProvenance => {
    const row = rows.get(id);
    if (!row || !row.scam_reports) throw new Error("indicator not found");
    return {
      indicatorId: id,
      analystId: row.scam_reports.analyst_id,
      evidenceFileId: row.evidence_file_id,
      contentHash: row.evidence_files?.content_hash ?? null,
    };
  };
  return evaluateIndependence(toProvenance(indicatorAId), toProvenance(indicatorBId));
}

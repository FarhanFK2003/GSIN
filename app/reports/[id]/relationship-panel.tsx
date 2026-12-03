// Report relationships (Task 7): matching status, Retry Matching (owner) and the
// relationships this report participates in. Similarity leads are labelled as potential
// leads only; relationships in review are never presented as valid matches.
import Link from "next/link";
import { EXCLUSION_LABELS, relationshipLevelLabel } from "@/lib/matching/corroborationView";
import { RetryMatchingButton } from "./retry-matching-button";
import { ReviewControls } from "./review-controls";

export interface RelationshipRow {
  id: string;
  report_a_id: string;
  report_b_id: string;
  relationship_type: "exact_match" | "similarity_lead";
  shared_normalized_value: string;
  similarity_score: number;
  normalization_rule: string | null;
  similarity_algorithm: string | null;
  discovery_timestamp: string;
  review_status: string;
  corroboration_level: string;
  indicator_a_id: string;
  indicator_b_id: string;
}

const MATCHING_STATUS_LABELS: Record<string, string> = {
  pending: "Matching pending",
  succeeded: "Matching complete",
  failed: "Matching failed",
};

function independenceText(check?: { isIndependent: boolean; reason: string | null }): string {
  if (!check) return " · Independence: not established (no evidence file on one side, or not checked yet).";
  if (check.isIndependent) return " · Independent sources: different Analysts, evidence files and content.";
  return ` · Not independent: ${EXCLUSION_LABELS[check.reason ?? ""] ?? check.reason}.`;
}

export function RelationshipPanel({
  reportId,
  isOwner,
  matchingStatus,
  matchingError,
  relationships,
  involvedRelationshipIds,
  independence,
}: {
  reportId: string;
  isOwner: boolean;
  matchingStatus: string;
  matchingError: string | null;
  relationships: RelationshipRow[];
  /** Relationships whose reports include one authored by the signed-in Analyst. */
  involvedRelationshipIds: Set<string>;
  /** Stored independence check for the pair, keyed by relationship id. */
  independence: Map<string, { isIndependent: boolean; reason: string | null }>;
}) {
  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Connections to other reports ({relationships.length})
        </h2>
        <span className="text-xs text-slate-400">{MATCHING_STATUS_LABELS[matchingStatus] ?? matchingStatus}</span>
      </div>
      {matchingStatus === "failed" && matchingError ? <p className="mt-2 text-xs text-rose-300">{matchingError}</p> : null}
      {isOwner ? (
        <div className="mt-3">
          <RetryMatchingButton reportId={reportId} />
        </div>
      ) : null}
      {relationships.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">No connections to other reports have been found.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {relationships.map((rel) => {
            const other = rel.report_a_id === reportId ? rel.report_b_id : rel.report_a_id;
            const inReview = rel.review_status === "needs_review";
            const lead = rel.relationship_type === "similarity_lead";
            return (
              <li key={rel.id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {inReview ? (
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
                      Needs review — no longer satisfies its matching rule
                    </span>
                  ) : lead ? (
                    <span className="rounded border border-dashed border-sky-500/50 px-2 py-0.5 text-xs text-sky-300">
                      Potential lead (similar URL, score {rel.similarity_score.toFixed(2)}) — not a confirmed match
                    </span>
                  ) : (
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">Exact match</span>
                  )}
                  <Link href={`/reports/${other}`} className="text-xs text-sky-300 underline">
                    Report {other.slice(0, 8)}
                  </Link>
                </div>
                <p className="mt-2 break-all font-mono text-sm text-slate-200">{rel.shared_normalized_value}</p>
                <p className="mt-1 text-xs text-slate-500">
                  Corroboration level: {relationshipLevelLabel(rel.relationship_type, rel.corroboration_level)}
                  {lead
                    ? " · Similarity leads never count as corroborating evidence."
                    : inReview
                      ? " · Not counted as evidence while under review."
                      : independenceText(independence.get(rel.id))}
                </p>
                {involvedRelationshipIds.has(rel.id) ? (
                  <div className="mt-2">
                    <ReviewControls
                      targetType="relationship"
                      targetId={rel.id}
                      level={rel.corroboration_level}
                      canConfirm={!inReview}
                      isLead={lead}
                    />
                  </div>
                ) : null}
                <p className="mt-1 text-xs text-slate-500">
                  {lead ? `Algorithm ${rel.similarity_algorithm}` : `Rule ${rel.normalization_rule}`} · discovered{" "}
                  {new Date(rel.discovery_timestamp).toLocaleString("en-US", { timeZone: "UTC" })} UTC
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

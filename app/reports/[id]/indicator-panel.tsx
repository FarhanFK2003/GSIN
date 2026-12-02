// Indicator review panel (Task 5.4). Server component: renders RLS-readable indicators with
// provenance; owner-only controls are client components backed by authorized actions.
import { EditIndicator, ManualIndicatorForm, RunExtractionButton } from "./indicator-controls";
import { EXCLUSION_LABELS, LEVEL_LABELS, type IndicatorCorroborationView } from "@/lib/matching/corroborationView";
import { INDICATOR_TYPE_LABELS } from "./indicator-labels";
import { ReviewControls } from "./review-controls";

export interface IndicatorRow {
  id: string;
  indicator_type: string;
  raw_value: string;
  original_extraction_value: string | null;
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

function ConfidenceBadge({ score }: { score: number | null }) {
  if (score === null) return null;
  const pct = `${Math.round(score * 100)}%`;
  if (score < 0.5) {
    return (
      <span className="rounded bg-amber-500/20 px-2 py-0.5 text-xs text-amber-300" title="Low AI confidence — review required">
        Low confidence {pct}
      </span>
    );
  }
  return (
    <span className={`rounded px-2 py-0.5 text-xs ${score >= 0.8 ? "bg-emerald-500/15 text-emerald-300" : "bg-sky-500/15 text-sky-300"}`}>
      Confidence {pct}
    </span>
  );
}

function CorroborationLine({ level, view }: { level: string; view?: IndicatorCorroborationView }) {
  const tone =
    level === "corroborated" || level === "human-reviewed"
      ? "text-emerald-300"
      : level === "disputed" || level === "invalidated"
        ? "text-rose-300"
        : "text-slate-400";
  return (
    <p className="mt-1 text-xs text-slate-500">
      Corroboration: <span className={tone}>{LEVEL_LABELS[level] ?? level}</span>
      {view ? (
        <>
          {" "}
          · Independent supporting sources: {view.independentSources}
          {view.independentSources > 0 ? " (plus this indicator)" : ""}
          {view.excluded.length > 0 ? ` · Not counted: ${view.excluded.map((r) => EXCLUSION_LABELS[r] ?? r).join("; ")}` : ""}
        </>
      ) : null}
    </p>
  );
}

function methodLabel(row: IndicatorRow): string {
  if (row.extraction_method === "manual_entry") return "Manual entry";
  if (row.extraction_method === "seed_script") return "Seed data";
  return `AI extraction (${row.extraction_model_id ?? row.extraction_method})`;
}

export function IndicatorPanel({
  reportId,
  isOwner,
  extractionStatus,
  extractionError,
  extractionUpdatedAt,
  indicators,
  evidence,
  corroboration,
}: {
  reportId: string;
  isOwner: boolean;
  extractionStatus: string;
  extractionError: string | null;
  extractionUpdatedAt: string | null;
  indicators: IndicatorRow[];
  evidence: { id: string; name: string }[];
  corroboration: Map<string, IndicatorCorroborationView>;
}) {
  const evidenceNames = new Map(evidence.map((e) => [e.id, e.name]));

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Indicators ({indicators.length})
        </h2>
        {isOwner ? (
          <RunExtractionButton
            reportId={reportId}
            label={extractionStatus === "pending" ? "Run AI extraction" : "Retry AI extraction"}
          />
        ) : null}
      </div>

      {extractionStatus === "failed" ? (
        <div role="alert" className="mt-3 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-200">
          Extraction failed — you can add indicators manually or retry.
          {extractionError ? <span className="mt-1 block text-xs text-rose-300/90">{extractionError}</span> : null}
        </div>
      ) : extractionStatus === "pending" ? (
        <p className="mt-3 text-xs text-slate-500">AI extraction has not completed for this report yet.</p>
      ) : (
        <p className="mt-3 text-xs text-slate-500">
          AI extraction completed
          {extractionUpdatedAt ? ` ${new Date(extractionUpdatedAt).toLocaleString("en-US", { timeZone: "UTC" })} UTC` : ""}.
        </p>
      )}

      <p className="mt-2 text-xs text-slate-500">
        Indicators are investigative leads. AI confidence reflects extraction certainty only — it is not evidence of fraud.
        Normalized values are what later cross-report comparison uses; a valid phone format does not prove a number is in use.
      </p>

      {indicators.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">No indicators recorded yet.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {indicators.map((row) => {
            const flagged = row.review_status === "flagged";
            const corrected = row.original_extraction_value !== null && row.original_extraction_value !== row.raw_value;
            const source = row.evidence_file_id ? (evidenceNames.get(row.evidence_file_id) ?? "Evidence file") : "Report text";
            return (
              <li
                key={row.id}
                className={`rounded-lg border p-4 ${flagged ? "border-amber-500/40 bg-amber-500/5" : "border-slate-800 bg-slate-900/60"}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs uppercase tracking-wider text-slate-500">
                      {INDICATOR_TYPE_LABELS[row.indicator_type] ?? row.indicator_type}
                    </p>
                    <p className="mt-1 break-all font-mono text-sm text-white">{row.raw_value}</p>
                    {corrected ? (
                      <p className="mt-1 break-all text-xs text-slate-500">
                        Originally extracted: <span className="font-mono">{row.original_extraction_value}</span>
                      </p>
                    ) : null}
                    {row.normalized_value !== null ? (
                      <p className="mt-1 break-all text-xs text-slate-400">
                        Normalized: <span className="font-mono text-slate-200">{row.normalized_value}</span>{" "}
                        <span className="text-slate-500">({row.normalization_rule})</span>
                      </p>
                    ) : row.normalization_rule === "pending_normalization" ? (
                      <p className="mt-1 text-xs text-slate-500">Normalization pending.</p>
                    ) : (
                      <p className="mt-1 text-xs text-amber-300">
                        Could not be normalized ({row.normalization_rule}) — excluded from cross-report comparison.
                      </p>
                    )}
                  </div>
                  <span className="flex flex-wrap gap-2">
                    {flagged ? (
                      <span className="rounded bg-amber-500/20 px-2 py-0.5 text-xs text-amber-300">⚑ Flagged for review</span>
                    ) : null}
                    <ConfidenceBadge score={row.confidence_score} />
                  </span>
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  Source: {source} · {methodLabel(row)} ·{" "}
                  {new Date(row.extraction_timestamp).toLocaleString("en-US", { timeZone: "UTC" })} UTC · Review: {row.review_status}
                </p>
                <CorroborationLine level={row.corroboration_level} view={corroboration.get(row.id)} />
                {isOwner ? (
                  <div className="mt-2">
                    <ReviewControls targetType="indicator" targetId={row.id} level={row.corroboration_level} canConfirm />
                  </div>
                ) : null}
                {isOwner && row.extraction_method !== "seed_script" ? (
                  <div className="mt-2">
                    <EditIndicator indicatorId={row.id} currentValue={row.raw_value} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {isOwner ? (
        <div className="mt-4 rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <h3 className="text-sm font-semibold text-white">Add indicator manually</h3>
          <div className="mt-2">
            <ManualIndicatorForm reportId={reportId} evidence={evidence} />
          </div>
        </div>
      ) : null}
    </section>
  );
}

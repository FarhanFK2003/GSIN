// Report-level AI indicator extraction (Task 5.2). Server-only; called with the
// service-role client by an authorization guard (report owner) — never directly.
//
//   1. Record the report's manual URLs / phones as manual_entry indicators (idempotent).
//   2. Check AI configuration — if missing, record a descriptive failure; manual indicator
//      entry keeps working.
//   3. Complete any missing evidence text within a time budget (text/PDF re-derivation,
//      image transcription, backfill of evidence accepted before Task 5). Each file is
//      re-read from the private `evidence` bucket and checked against its content_hash.
//   4. One structured extraction call over the report text + stored evidence texts.
//   5. Persist through record_ai_indicators (unique natural key → retries never
//      duplicate) and record the report-level status.
//
// Failures never delete or alter previously stored data (Requirement 14.3); the report
// stays saved with extraction_status = 'failed' and a safe error message (Requirement 2.5).
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runMatchingAndRecordStatus, type MatchingOutcome } from "@/lib/matching/matchingEngine";
import { normalizePendingIndicators } from "@/lib/normalization/normalizationService";
import { recoverTextExtraction, type ExtractionStatus } from "@/lib/storage/storageService";
import { getExtractionProvider, toImageTextExtractor, type ProviderResult } from "./providerFactory";
import type { EvidenceText } from "./types";

export interface ReportExtractionOutcome {
  status: "succeeded" | "failed";
  error?: string;
  indicatorsAdded: number;
  manualIndicatorsAdded: number;
  /** Evidence files whose text is still unavailable (e.g. image transcription pending). */
  evidenceWithoutText: number;
  /** Task 7: matching outcome (runs after normalization; never affects the report). */
  matchingStatus?: MatchingOutcome["status"];
}

export interface ReportExtractionDeps {
  getProvider?: (options?: { timeoutMs?: number }) => ProviderResult;
  now?: () => number;
  /** Time allowed for completing missing evidence text before the indicator call. */
  evidenceBudgetMs?: number;
  /** Matching step (Task 7); injectable for tests. */
  runMatching?: (admin: SupabaseClient, reportId: string) => Promise<MatchingOutcome>;
}

interface EvidenceRow {
  id: string;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  content_hash: string;
  extraction_status: ExtractionStatus;
  extraction_path: EvidenceText["extractionPath"] | null;
  extracted_text: string | null;
}

const EVIDENCE_COLUMNS =
  "id, file_name, storage_path, mime_type, content_hash, extraction_status, extraction_path, extracted_text";

/** Evidence whose text can still be produced, and from which statuses it may be updated. */
function textCompletionPlan(row: EvidenceRow): ExtractionStatus[] | null {
  if (row.extracted_text !== null) return null;
  if (row.extraction_status === "pending") return ["pending"];
  // Accepted before Task 5 stored text: re-derive the text without changing the outcome.
  if (row.extraction_status === "succeeded") return ["succeeded"];
  // Image transcription failed earlier (e.g. provider outage): retry it.
  if (row.extraction_status === "failed" && row.extraction_path === "vlm_image") return ["failed"];
  return null;
}

export async function runReportExtraction(
  admin: SupabaseClient,
  reportId: string,
  deps: ReportExtractionDeps = {},
): Promise<ReportExtractionOutcome> {
  const getProvider = deps.getProvider ?? getExtractionProvider;
  const now = deps.now ?? Date.now;
  const match = deps.runMatching ?? runMatchingAndRecordStatus;
  const outcome: ReportExtractionOutcome = {
    status: "failed",
    indicatorsAdded: 0,
    manualIndicatorsAdded: 0,
    evidenceWithoutText: 0,
  };

  async function setStatus(status: "succeeded" | "failed", error: string | null) {
    const { error: updateError } = await admin
      .from("scam_reports")
      .update({ extraction_status: status, extraction_error: error, extraction_updated_at: new Date(now()).toISOString() })
      .eq("id", reportId);
    if (updateError) console.error("report extraction status update failed", { reportId, error: updateError.message });
  }

  async function fail(error: string): Promise<ReportExtractionOutcome> {
    // Indicators recorded before the failure (e.g. report-form values) are still normalized.
    await normalizePendingIndicators(admin, reportId);
    // ...and matched (Task 7); a matching failure is recorded separately, never here.
    const matching = await match(admin, reportId);
    await setStatus("failed", error.slice(0, 500));
    return { ...outcome, status: "failed", error, matchingStatus: matching.status };
  }

  // 1. Manual values from the report form (independent of AI configuration).
  const manual = await admin.rpc("record_report_manual_indicators", { p_report_id: reportId });
  if (manual.error) console.error("manual indicator conversion failed", { reportId, error: manual.error.message });
  else outcome.manualIndicatorsAdded = Number(manual.data ?? 0);

  // 2. AI configuration.
  const indicatorProvider = getProvider({ timeoutMs: 30_000 });
  if (!indicatorProvider.ok) return fail(indicatorProvider.error);

  const { data: report, error: reportError } = await admin
    .from("scam_reports")
    .select("id, title, description")
    .eq("id", reportId)
    .maybeSingle();
  if (reportError || !report) return fail("The report could not be loaded for extraction.");

  // 3. Complete missing evidence text within the budget.
  const loadEvidence = async () => {
    const { data, error } = await admin
      .from("evidence_files")
      .select(EVIDENCE_COLUMNS)
      .eq("report_id", reportId)
      .order("uploaded_at", { ascending: true });
    return error ? null : ((data ?? []) as EvidenceRow[]);
  };
  let evidence = await loadEvidence();
  if (evidence === null) return fail("The report's evidence could not be loaded for extraction.");

  const deadline = now() + (deps.evidenceBudgetMs ?? 20_000);
  const imageProvider = getProvider({ timeoutMs: 20_000 });
  const imageExtractor = imageProvider.ok ? toImageTextExtractor(imageProvider.provider) : undefined;
  const pending = evidence
    .map((row) => ({ row, allowFrom: textCompletionPlan(row) }))
    .filter((p): p is { row: EvidenceRow; allowFrom: ExtractionStatus[] } => p.allowFrom !== null);

  // Up to 3 files at a time; nothing new starts after the budget is spent.
  const queue = [...pending];
  await Promise.all(
    Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (let next = queue.shift(); next && now() < deadline; next = queue.shift()) {
        await recoverTextExtraction(admin, next.row, { imageExtractor }, next.allowFrom);
      }
    }),
  );
  if (pending.length > 0) {
    evidence = (await loadEvidence()) ?? evidence;
  }

  const evidenceTexts: EvidenceText[] = evidence
    .filter((row) => row.extracted_text !== null && row.extracted_text.trim() !== "" && row.extraction_path !== null)
    .map((row) => ({
      evidenceFileId: row.id,
      fileName: row.file_name,
      textContent: row.extracted_text as string,
      extractionPath: row.extraction_path as EvidenceText["extractionPath"],
    }));
  outcome.evidenceWithoutText = evidence.length - evidenceTexts.length;

  // 4. Structured extraction.
  const provider = indicatorProvider.provider;
  const result = await provider.extractIndicators({
    reportId,
    reportText: `${report.title}\n\n${report.description}`,
    evidenceTexts,
  });
  if (!result.success) return fail(result.error);

  // 5. Persist idempotently.
  const recorded = await admin.rpc("record_ai_indicators", {
    p_report_id: reportId,
    p_model_id: provider.modelId,
    p_rows: result.data.map((indicator) => ({
      type: indicator.indicatorType,
      value: indicator.rawValue,
      confidence: indicator.confidence,
      evidence_file_id: indicator.evidenceFileId,
    })),
  });
  if (recorded.error) {
    console.error("AI indicator persistence failed", { reportId, error: recorded.error.message });
    return fail("The extracted indicators could not be stored. Retry extraction.");
  }

  outcome.indicatorsAdded = Number(recorded.data ?? 0);
  // 6. Normalize everything still pending (new AI + manual indicators; idempotent, Task 6).
  await normalizePendingIndicators(admin, reportId);
  // 7. Match against all other reports (Task 7; idempotent, never throws).
  const matching = await match(admin, reportId);
  await setStatus("succeeded", null);
  return { ...outcome, status: "succeeded", matchingStatus: matching.status };
}

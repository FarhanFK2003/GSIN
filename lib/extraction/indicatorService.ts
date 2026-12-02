// Analyst-facing indicator operations (Tasks 5.2–5.3), each behind withAuthorizedAdmin
// (SSR client → getUser() → report-owner authorization → service-role client). The SQL
// functions re-check ownership inside their own transactions. Server-only.
import "server-only";
import { z } from "zod";
import { ForbiddenError, UnauthorizedError, withAuthorizedAdmin } from "@/lib/supabase/requireAnalyst";
import { reevaluateIndicatorRelationships, runMatchingAndRecordStatus } from "@/lib/matching/matchingEngine";
import { normalizeIndicatorById } from "@/lib/normalization/normalizationService";
import { readExtractionConfig } from "./config";
import { runReportExtraction, type ReportExtractionOutcome } from "./reportExtraction";
import { INDICATOR_TYPES } from "./types";

export const SESSION_EXPIRED = "Your session has expired. Sign in again.";

export const indicatorValueSchema = z
  .string()
  .transform((v) => v.trim())
  .pipe(
    z
      .string()
      .min(1, "Enter a value.")
      .max(2048, "Values must be 2,048 characters or fewer.")
      .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Values cannot contain control characters."),
  );

export const manualIndicatorSchema = z.object({
  reportId: z.string().uuid(),
  type: z.enum(INDICATOR_TYPES),
  value: indicatorValueSchema,
  evidenceFileId: z.string().uuid().nullable(),
});

export async function isReportOwner(
  supabase: Parameters<Parameters<typeof withAuthorizedAdmin>[0]>[0]["supabase"],
  reportId: string,
  userId: string,
): Promise<boolean> {
  const { data } = await supabase.from("scam_reports").select("analyst_id").eq("id", reportId).maybeSingle();
  return data?.analyst_id === userId;
}

export function mapError(error: unknown, forbidden: string, fallback: string): { ok: false; error: string } {
  if (error instanceof UnauthorizedError) return { ok: false, error: SESSION_EXPIRED };
  if (error instanceof ForbiddenError) return { ok: false, error: forbidden };
  console.error("indicator operation failed", { error: error instanceof Error ? error.message : String(error) });
  return { ok: false, error: fallback };
}

/**
 * Server-side limits on paid AI extraction runs (run + retry share them). Enforced
 * atomically by consume_ai_extraction_quota after getUser() and the owner check.
 */
export const AI_EXTRACTION_LIMITS = {
  perReport: { limit: 3, windowSeconds: 10 * 60 },
  perAnalyst: { limit: 20, windowSeconds: 60 * 60 },
} as const;

export type ExtractionResult =
  | { ok: true; data: ReportExtractionOutcome }
  | { ok: false; error: string; rateLimited?: true; retryAfterSeconds?: number };

export function rateLimitMessage(scope: "report" | "analyst", retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  const wait = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return scope === "report"
    ? `AI extraction was run several times for this report recently. Try again in about ${wait}, or add indicators manually.`
    : `You have reached the AI extraction limit for now. Try again in about ${wait}, or add indicators manually.`;
}

export async function extractIndicatorsAsReportOwner(reportId: string): Promise<ExtractionResult> {
  try {
    return await withAuthorizedAdmin(
      ({ supabase, user }) => isReportOwner(supabase, reportId, user.id),
      async (admin, { user }): Promise<ExtractionResult> => {
        // Only runs that can reach the paid AI API consume quota; without configuration the
        // run fails fast (descriptive error) and still records manual indicators.
        if (readExtractionConfig().ok) {
          const quota = await admin.rpc("consume_ai_extraction_quota", {
            p_report_id: reportId,
            p_analyst_id: user.id,
            p_report_limit: AI_EXTRACTION_LIMITS.perReport.limit,
            p_report_window_seconds: AI_EXTRACTION_LIMITS.perReport.windowSeconds,
            p_analyst_limit: AI_EXTRACTION_LIMITS.perAnalyst.limit,
            p_analyst_window_seconds: AI_EXTRACTION_LIMITS.perAnalyst.windowSeconds,
          });
          if (quota.error || !quota.data) {
            // Fail closed: never call the paid API when the limit cannot be checked.
            if (quota.error && /ai_quota_forbidden/.test(quota.error.message)) throw new ForbiddenError();
            throw new Error(`rate limit check failed: ${quota.error?.message ?? "no result"}`);
          }
          const decision = quota.data as { allowed: boolean; scope?: "report" | "analyst"; retry_after_seconds?: number };
          if (!decision.allowed) {
            const retryAfterSeconds = decision.retry_after_seconds ?? 60;
            return {
              ok: false,
              rateLimited: true,
              retryAfterSeconds,
              error: rateLimitMessage(decision.scope ?? "report", retryAfterSeconds),
            };
          }
        }
        return { ok: true, data: await runReportExtraction(admin, reportId) };
      },
    );
  } catch (error) {
    return mapError(error, "Only the report author can run extraction.", "Extraction could not run. Please try again.");
  }
}

export async function addManualIndicatorAsReportOwner(
  input: z.infer<typeof manualIndicatorSchema>,
): Promise<{ ok: true; data: { status: "created" | "duplicate" } } | { ok: false; error: string }> {
  try {
    return await withAuthorizedAdmin(
      ({ supabase, user }) => isReportOwner(supabase, input.reportId, user.id),
      async (admin, { user }) => {
        const { data, error } = await admin.rpc("add_manual_indicator", {
          p_report_id: input.reportId,
          p_analyst_id: user.id,
          p_type: input.type,
          p_value: input.value,
          p_evidence_file_id: input.evidenceFileId,
        });
        if (error) {
          if (/indicator_forbidden/.test(error.message)) throw new ForbiddenError();
          if (error.code === "23503") return { ok: false as const, error: "That evidence file does not belong to this report." };
          throw new Error(error.message);
        }
        const created = data as { status: "created" | "duplicate"; indicator_id?: string };
        // Normalize the new indicator right away (Task 6); failures leave it pending for
        // the next extraction run, which normalizes all pending indicators.
        if (created.status === "created" && created.indicator_id) {
          await normalizeIndicatorById(admin, created.indicator_id, user.id);
          // Task 7: match the report again (idempotent; failures only set matching_status).
          await runMatchingAndRecordStatus(admin, input.reportId);
        }
        return { ok: true as const, data: { status: created.status } };
      },
    );
  } catch (error) {
    return mapError(error, "Only the report author can add indicators.", "The indicator could not be added. Please try again.");
  }
}

export async function editIndicatorAsReportOwner(
  indicatorId: string,
  rawValue: string,
): Promise<{ ok: true; data: { status: "updated" | "unchanged" } } | { ok: false; error: string }> {
  try {
    return await withAuthorizedAdmin(
      async ({ supabase, user }) => {
        const { data } = await supabase.from("indicators").select("report_id").eq("id", indicatorId).maybeSingle();
        return data ? isReportOwner(supabase, data.report_id as string, user.id) : false;
      },
      async (admin, { user }) => {
        const { data, error } = await admin.rpc("edit_indicator", {
          p_indicator_id: indicatorId,
          p_analyst_id: user.id,
          p_raw_value: rawValue,
        });
        if (error) {
          if (/indicator_forbidden/.test(error.message)) throw new ForbiddenError();
          throw new Error(error.message);
        }
        const edited = data as { status: "updated" | "unchanged" };
        // Re-normalize the corrected value (edit_indicator reset it to pending).
        if (edited.status === "updated") {
          const normalized = await normalizeIndicatorById(admin, indicatorId, user.id);
          // Task 7.2: edit_indicator cleared normalized_value. If normalization did not apply
          // a new value (error / stale), re-evaluate anyway so relationships referencing the
          // corrected indicator never stay presented as valid ("normalized"/"flagged" already
          // re-evaluated inside normalizeIndicatorById).
          if (normalized !== "normalized" && normalized !== "flagged") {
            await reevaluateIndicatorRelationships(admin, indicatorId, user.id);
          }
          const { data: owner } = await admin.from("indicators").select("report_id").eq("id", indicatorId).maybeSingle();
          if (owner?.report_id) await runMatchingAndRecordStatus(admin, owner.report_id as string);
        }
        return { ok: true as const, data: { status: edited.status } };
      },
    );
  } catch (error) {
    return mapError(error, "Only the report author can edit indicators.", "The indicator could not be updated. Please try again.");
  }
}

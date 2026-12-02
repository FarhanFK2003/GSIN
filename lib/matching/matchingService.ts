// Retry Matching (Task 7.2): SSR client → getUser() → report-owner check → only then the
// service-role client → the same runMatching entry point used after extraction.
// Idempotent: re-running records nothing twice (relationships_unique_pair). Server-only.
import "server-only";
import { isReportOwner, mapError } from "@/lib/extraction/indicatorService";
import { withAuthorizedAdmin } from "@/lib/supabase/requireAnalyst";
import { runMatchingAndRecordStatus, type MatchingSummary } from "./matchingEngine";

export type RetryMatchingResult =
  | { ok: true; data: { summary: MatchingSummary; message: string } }
  | { ok: false; error: string };

export function describeMatchingSummary(summary: MatchingSummary): string {
  if (summary.proposed === 0) return "Matching finished. No connections to other reports were found.";
  const parts: string[] = [];
  if (summary.created > 0) parts.push(`${summary.created} new`);
  if (summary.existing > 0) parts.push(`${summary.existing} already recorded`);
  if (summary.reactivated > 0) parts.push(`${summary.reactivated} restored from review`);
  if (summary.conflicts > 0) parts.push(`${summary.conflicts} kept for review`);
  if (summary.rejected > 0) parts.push(`${summary.rejected} rejected by validation`);
  return `Matching finished: ${parts.join(", ") || "nothing to record"}.`;
}

export async function retryMatchingAsReportOwner(reportId: string): Promise<RetryMatchingResult> {
  try {
    return await withAuthorizedAdmin(
      ({ supabase, user }) => isReportOwner(supabase, reportId, user.id),
      async (admin): Promise<RetryMatchingResult> => {
        const outcome = await runMatchingAndRecordStatus(admin, reportId);
        if (outcome.status === "failed" || !outcome.summary) {
          return { ok: false, error: outcome.error ?? "Matching could not be completed. Please try again." };
        }
        return { ok: true, data: { summary: outcome.summary, message: describeMatchingSummary(outcome.summary) } };
      },
    );
  } catch (error) {
    return mapError(error, "Only the report author can retry matching.", "Matching could not run. Please try again.");
  }
}

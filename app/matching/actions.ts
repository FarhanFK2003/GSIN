"use server";

// Retry Matching Server Action (Task 7.2). Input validated here; authentication (getUser),
// report-owner authorization and service-role use happen in lib/matching/matchingService.ts.
import { z } from "zod";
import { retryMatchingAsReportOwner } from "@/lib/matching/matchingService";
import { reviewCorroborationAsInvolvedAnalyst, reviewInputSchema } from "@/lib/matching/reviewService";

// Explicit Analyst review (Task 8): confirm / dispute / invalidate. Authorization (getUser +
// involved report author) happens in lib/matching/reviewService.ts and again in SQL.
export async function reviewCorroboration(input: {
  targetType: unknown;
  targetId: unknown;
  decision: unknown;
}): Promise<{ ok: true; corroborationLevel: string } | { ok: false; error: string }> {
  const parsed = reviewInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid review request." };
  const result = await reviewCorroborationAsInvolvedAnalyst(parsed.data);
  return result.ok ? { ok: true, corroborationLevel: result.data.corroborationLevel } : result;
}

export async function retryMatching(
  reportId: unknown,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const parsed = z.string().uuid().safeParse(reportId);
  if (!parsed.success) return { ok: false, error: "Invalid report reference." };
  const result = await retryMatchingAsReportOwner(parsed.data);
  return result.ok ? { ok: true, message: result.data.message } : result;
}

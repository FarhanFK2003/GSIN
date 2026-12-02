"use server";

// Retry Matching Server Action (Task 7.2). Input validated here; authentication (getUser),
// report-owner authorization and service-role use happen in lib/matching/matchingService.ts.
import { z } from "zod";
import { retryMatchingAsReportOwner } from "@/lib/matching/matchingService";

export async function retryMatching(
  reportId: unknown,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const parsed = z.string().uuid().safeParse(reportId);
  if (!parsed.success) return { ok: false, error: "Invalid report reference." };
  const result = await retryMatchingAsReportOwner(parsed.data);
  return result.ok ? { ok: true, message: result.data.message } : result;
}

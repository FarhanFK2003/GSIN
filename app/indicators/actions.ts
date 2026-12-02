"use server";

// Indicator Server Actions (Tasks 5.2–5.4): run/retry AI extraction, manual entry and
// correction. Inputs are validated here; authorization (getUser + report owner) happens in
// lib/extraction/indicatorService.ts and again inside the SQL functions.
import { z } from "zod";
import {
  addManualIndicatorAsReportOwner,
  editIndicatorAsReportOwner,
  extractIndicatorsAsReportOwner,
  indicatorValueSchema,
  manualIndicatorSchema,
} from "@/lib/extraction/indicatorService";
import type { ReportExtractionOutcome } from "@/lib/extraction/reportExtraction";

const uuid = z.string().uuid();

export async function extractReportIndicators(
  reportId: unknown,
): Promise<
  | { ok: true; data: ReportExtractionOutcome }
  | { ok: false; error: string; rateLimited?: true; retryAfterSeconds?: number }
> {
  const parsed = uuid.safeParse(reportId);
  if (!parsed.success) return { ok: false, error: "Invalid report reference." };
  return extractIndicatorsAsReportOwner(parsed.data);
}

export async function addManualIndicator(input: {
  reportId: unknown;
  type: unknown;
  value: unknown;
  evidenceFileId?: unknown;
}): Promise<{ ok: true; status: "created" | "duplicate" } | { ok: false; error: string }> {
  const parsed = manualIndicatorSchema.safeParse({
    reportId: input.reportId,
    type: input.type,
    value: input.value,
    evidenceFileId: input.evidenceFileId === "" || input.evidenceFileId === undefined ? null : input.evidenceFileId,
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid indicator." };
  }
  const result = await addManualIndicatorAsReportOwner(parsed.data);
  return result.ok ? { ok: true, status: result.data.status } : result;
}

export async function editIndicator(
  indicatorId: unknown,
  value: unknown,
): Promise<{ ok: true; status: "updated" | "unchanged" } | { ok: false; error: string }> {
  const id = uuid.safeParse(indicatorId);
  if (!id.success) return { ok: false, error: "Invalid indicator reference." };
  const parsedValue = indicatorValueSchema.safeParse(value);
  if (!parsedValue.success) return { ok: false, error: parsedValue.error.issues[0]?.message ?? "Invalid value." };
  const result = await editIndicatorAsReportOwner(id.data, parsedValue.data);
  return result.ok ? { ok: true, status: result.data.status } : result;
}

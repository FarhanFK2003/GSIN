"use server";

// Investigation report request (Task 13.2 → Task 14 seam). Authenticates with getUser()
// and validates the selection server-side against what the Analyst can read (RLS): 2–10
// distinct reports, each linked to another selected report by an active relationship.
// Generation itself (SummaryProvider, citation validation, persistence, /investigations/[id])
// is Task 14: until then a valid request is answered with "not available yet" — no AI call,
// no service-role client, nothing persisted.
import { z } from "zod";
import {
  GENERATION_NOT_AVAILABLE,
  isLinking,
  SELECTION_LIMITS,
  validateSelection,
  type DashboardRelationshipRow,
} from "@/lib/dashboard/buildDashboard";
import { requireAnalyst, UnauthorizedError } from "@/lib/supabase/requireAnalyst";

export type InvestigationRequestResult =
  | { ok: true; reportIds: string[] }
  | { ok: false; error: string; unlinked?: string[]; notAvailable?: true };

const selectionSchema = z.array(z.string().uuid()).min(1).max(50);

export async function requestInvestigationReport(reportIds: unknown): Promise<InvestigationRequestResult> {
  const parsed = selectionSchema.safeParse(reportIds);
  if (!parsed.success) return { ok: false, error: "Invalid report selection." };
  const ids = [...new Set(parsed.data)];
  if (ids.length < SELECTION_LIMITS.min || ids.length > SELECTION_LIMITS.max) {
    return validateSelection(ids, new Set(ids), []) as InvestigationRequestResult;
  }

  try {
    const { supabase } = await requireAnalyst();
    const list = ids.join(",");
    const [reports, relationships] = await Promise.all([
      supabase.from("scam_reports").select("id").in("id", ids),
      supabase
        .from("relationships")
        .select("report_a_id, report_b_id, review_status, corroboration_level")
        .in("report_a_id", ids)
        .in("report_b_id", ids)
        .limit(5000),
    ]);
    if (reports.error || relationships.error) {
      console.error("investigation selection lookup failed", { error: (reports.error ?? relationships.error)?.message, list });
      return { ok: false, error: "The selection could not be checked. Please try again." };
    }
    const readable = new Set(((reports.data ?? []) as { id: string }[]).map((r) => r.id));
    const links = ((relationships.data ?? []) as Pick<DashboardRelationshipRow, "report_a_id" | "report_b_id" | "review_status" | "corroboration_level">[])
      .filter(isLinking)
      .map((r): [string, string] => [r.report_a_id, r.report_b_id]);
    const check = validateSelection(ids, readable, links);
    if (!check.ok) return check;
    return { ok: false, error: GENERATION_NOT_AVAILABLE, notAvailable: true };
  } catch (error) {
    if (error instanceof UnauthorizedError) return { ok: false, error: "Your session has expired. Sign in again." };
    console.error("investigation request failed", { error: error instanceof Error ? error.message : String(error) });
    return { ok: false, error: "The selection could not be checked. Please try again." };
  }
}

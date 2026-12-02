// Explicit Analyst corroboration decisions (Task 8.2; Requirements 4.7, 4.8):
// confirm (human-reviewed), dispute, invalidate — on an indicator or a relationship.
// SSR client → getUser() → involved-author check (RLS read) → only then the service-role
// client → review_corroboration, which re-checks authorization and the transition table in
// its own transaction and audits analyst id + timestamp. Afterwards automated corroboration
// is recalculated for the affected indicators and their exact-match neighbours. Server-only.
import "server-only";
import { z } from "zod";
import { mapError } from "@/lib/extraction/indicatorService";
import { ForbiddenError, withAuthorizedAdmin } from "@/lib/supabase/requireAnalyst";
import { recalculateCorroboration, withExactMatchNeighbours } from "./corroboration";

export const reviewInputSchema = z.object({
  targetType: z.enum(["indicator", "relationship"]),
  targetId: z.string().uuid(),
  decision: z.enum(["human-reviewed", "disputed", "invalidated"]),
});
export type ReviewInput = z.infer<typeof reviewInputSchema>;

export type ReviewResult =
  | { ok: true; data: { status: "updated" | "unchanged"; corroborationLevel: string } }
  | { ok: false; error: string };

const FORBIDDEN = "Only an author of the involved report can review this.";

export async function reviewCorroborationAsInvolvedAnalyst(input: ReviewInput): Promise<ReviewResult> {
  try {
    return await withAuthorizedAdmin(
      async ({ supabase, user }) => {
        if (input.targetType === "indicator") {
          const { data } = await supabase.from("indicators").select("report_id").eq("id", input.targetId).maybeSingle();
          if (!data) return false;
          const { data: report } = await supabase.from("scam_reports").select("analyst_id").eq("id", data.report_id).maybeSingle();
          return report?.analyst_id === user.id;
        }
        const { data } = await supabase
          .from("relationships")
          .select("report_a_id, report_b_id")
          .eq("id", input.targetId)
          .maybeSingle();
        if (!data) return false;
        const { data: reports } = await supabase
          .from("scam_reports")
          .select("analyst_id")
          .in("id", [data.report_a_id, data.report_b_id]);
        return ((reports ?? []) as { analyst_id: string }[]).some((r) => r.analyst_id === user.id);
      },
      async (admin, { user }): Promise<ReviewResult> => {
        const { data, error } = await admin.rpc("review_corroboration", {
          p_target_table: input.targetType === "indicator" ? "indicators" : "relationships",
          p_target_id: input.targetId,
          p_analyst_id: user.id,
          p_decision: input.decision,
        });
        if (error) {
          if (/review_forbidden/.test(error.message)) throw new ForbiddenError();
          throw new Error(error.message);
        }
        const result = data as { status: string; corroboration_level?: string; affected_indicator_ids?: string[] };
        if (result.status === "not_found") throw new ForbiddenError();
        if (result.status === "not_allowed") {
          return {
            ok: false,
            error:
              "That change is not allowed: only unverified or corroborated items (and relationships not awaiting review) can be confirmed, and disputed or invalidated decisions are final.",
          };
        }
        if (result.status === "updated") {
          await recalculateCorroboration(admin, await withExactMatchNeighbours(admin, result.affected_indicator_ids ?? []));
        }
        return {
          ok: true,
          data: { status: result.status as "updated" | "unchanged", corroborationLevel: result.corroboration_level ?? input.decision },
        };
      },
    );
  } catch (error) {
    return mapError(error, FORBIDDEN, "The review could not be recorded. Please try again.");
  }
}

// Corroboration recalculation (Task 8.2). Server-only; receives the service-role client
// from an authorized caller. Every decision is made by recalculate_indicator_corroboration
// (row lock per indicator → idempotent and safe under concurrency).
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface CorroborationSummary {
  checked: number;
  corroborated: number;
  downgraded: number;
  errors: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Recalculates each indicator once (deduplicated, sorted for a stable order). Never throws. */
export async function recalculateCorroboration(admin: SupabaseClient, indicatorIds: Iterable<string>): Promise<CorroborationSummary> {
  const summary: CorroborationSummary = { checked: 0, corroborated: 0, downgraded: 0, errors: 0 };
  for (const id of [...new Set(indicatorIds)].sort()) {
    summary.checked++;
    try {
      const { data, error } = await admin.rpc("recalculate_indicator_corroboration", { p_indicator_id: id });
      if (error || !data) {
        console.error("corroboration recalculation failed", { indicatorId: id, error: error?.message });
        summary.errors++;
        continue;
      }
      const status = (data as { status: string }).status;
      if (status === "corroborated") summary.corroborated++;
      else if (status === "downgraded") summary.downgraded++;
    } catch (error) {
      console.error("corroboration recalculation failed", { indicatorId: id, error: error instanceof Error ? error.message : String(error) });
      summary.errors++;
    }
  }
  return summary;
}

/**
 * The indicators plus every indicator related to them by exact_match (whose support may
 * depend on them). Used after an Analyst dispute/invalidation or confirmation.
 */
export async function withExactMatchNeighbours(admin: SupabaseClient, indicatorIds: string[]): Promise<string[]> {
  const ids = indicatorIds.filter((id) => UUID.test(id));
  if (ids.length === 0) return [];
  const list = ids.join(",");
  const { data, error } = await admin
    .from("relationships")
    .select("indicator_a_id, indicator_b_id")
    .eq("relationship_type", "exact_match")
    .or(`indicator_a_id.in.(${list}),indicator_b_id.in.(${list})`)
    .limit(1000);
  if (error) {
    console.error("neighbour lookup failed", { error: error.message });
    return ids;
  }
  const out = new Set(ids);
  for (const row of (data ?? []) as { indicator_a_id: string; indicator_b_id: string }[]) {
    out.add(row.indicator_a_id);
    out.add(row.indicator_b_id);
  }
  return [...out];
}

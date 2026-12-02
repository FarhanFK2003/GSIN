import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { DASHBOARD_COLUMNS, DASHBOARD_LIMITS, DashboardDataError, loadDashboard } = await import("./dashboardData");
const { GRAPH_COLUMNS } = await import("@/lib/graph/graphData");

function rlsClient(rows: Record<string, unknown[]>, failing?: string) {
  const requests: { table: string; columns: string; limit?: number }[] = [];
  const client = {
    from: (table: string) => ({
      select: (columns: string) => {
        const request: { table: string; columns: string; limit?: number } = { table, columns };
        requests.push(request);
        const chain = {
          order: () => chain,
          limit: (n: number) => {
            request.limit = n;
            return Promise.resolve(table === failing ? { data: null, error: { message: "down" } } : { data: rows[table] ?? [], error: null });
          },
        };
        return chain;
      },
    }),
  };
  return { client: client as unknown as SupabaseClient, requests };
}

const rows = {
  scam_reports: [{ id: "a", title: "A", created_at: "2026-12-01T00:00:00Z", analyst_id: "u1", extraction_status: "succeeded", matching_status: "succeeded" }],
  indicators: [],
  relationships: [],
};

describe("loadDashboard", () => {
  it("reads reports, indicators and relationships through the given (RLS) client only", async () => {
    const { client, requests } = rlsClient(rows);
    const d = await loadDashboard(client, "u1");
    expect(requests.map((r) => r.table).sort()).toEqual(["indicators", "relationships", "scam_reports"]);
    expect(d.reports).toHaveLength(1);
    expect(d.viewerId).toBe("u1");
  });

  it("selects only columns already proven readable by Analysts (subset of the verified graph listings)", async () => {
    const graph: Record<string, string> = { scam_reports: GRAPH_COLUMNS.reports, indicators: GRAPH_COLUMNS.indicators, relationships: GRAPH_COLUMNS.relationships };
    const { client, requests } = rlsClient(rows);
    await loadDashboard(client, "u1");
    for (const r of requests) {
      const allowed = new Set(graph[r.table].split(",").map((c) => c.trim()));
      for (const column of r.columns.split(",").map((c) => c.trim())) expect(allowed.has(column)).toBe(true);
      expect(r.columns).not.toMatch(/storage_path|extracted_text|description|\*/);
    }
    expect(Object.keys(DASHBOARD_COLUMNS)).toEqual(["reports", "indicators", "relationships"]);
  });

  it("applies limits and flags truncation", async () => {
    const many = Array.from({ length: DASHBOARD_LIMITS.reports }, (_, n) => ({ ...rows.scam_reports[0], id: `r${n}` }));
    const { client, requests } = rlsClient({ ...rows, scam_reports: many });
    const d = await loadDashboard(client, "u1");
    expect(requests.find((r) => r.table === "scam_reports")!.limit).toBe(DASHBOARD_LIMITS.reports);
    expect(d.truncated).toBe(true);
  });

  it("fails loudly when a listing fails", async () => {
    const { client } = rlsClient(rows, "indicators");
    await expect(loadDashboard(client, "u1")).rejects.toBeInstanceOf(DashboardDataError);
  });
});

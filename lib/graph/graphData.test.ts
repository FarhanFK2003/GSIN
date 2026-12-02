import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { VIEWER, evidenceRows, indicatorRows, relationshipRows, reportRows } from "./graphFixtures";

vi.mock("server-only", () => ({}));

const { GRAPH_COLUMNS, GRAPH_LIMITS, GraphDataError, loadGraphData } = await import("./graphData");

/** RLS-scoped client stand-in: records the columns and limits requested per table. */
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
            return Promise.resolve(
              table === failing ? { data: null, error: { message: "boom" } } : { data: rows[table] ?? [], error: null },
            );
          },
        };
        return chain;
      },
    }),
  };
  return { client: client as unknown as SupabaseClient, requests };
}

const rows = { scam_reports: reportRows, evidence_files: evidenceRows, indicators: indicatorRows, relationships: relationshipRows };

describe("loadGraphData", () => {
  it("reads the four listings through the given (RLS) client and assembles the graph", async () => {
    const { client, requests } = rlsClient(rows);
    const graph = await loadGraphData(client, VIEWER);
    expect(requests.map((r) => r.table).sort()).toEqual(["evidence_files", "indicators", "relationships", "scam_reports"]);
    expect(graph.reports).toHaveLength(3);
    expect(graph.relationships).toHaveLength(3);
    expect(graph.viewerId).toBe(VIEWER);
  });

  it("never selects storage paths, evidence text, report narratives or audit data", async () => {
    const { client, requests } = rlsClient(rows);
    await loadGraphData(client, VIEWER);
    for (const r of requests) {
      expect(r.columns).not.toMatch(/storage_path|extracted_text|description|manual_|content_hash|\*/);
    }
    expect(requests.find((r) => r.table === "evidence_files")!.columns).toBe(GRAPH_COLUMNS.evidence);
    expect(requests.some((r) => r.table === "analyst_audit_log")).toBe(false);
  });

  it("applies the MVP limits and flags truncation", async () => {
    const many = Array.from({ length: GRAPH_LIMITS.reports }, (_, i) => ({ ...reportRows[0], id: `r${i}` }));
    const { client, requests } = rlsClient({ ...rows, scam_reports: many });
    const graph = await loadGraphData(client, VIEWER);
    expect(requests.find((r) => r.table === "scam_reports")!.limit).toBe(GRAPH_LIMITS.reports);
    expect(graph.truncated).toBe(true);
  });

  it("column lists match the database verification (supabase/verify/task10_graph_reads.sql)", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("supabase/verify/task10_graph_reads.sql", "utf8").replace(/\r\n/g, "\n"); // CRLF-safe
    for (const columns of Object.values(GRAPH_COLUMNS)) expect(sql).toContain(`select ${columns}\n`);
  });

  it("fails loudly (no partial graph) when a listing fails", async () => {
    const { client } = rlsClient(rows, "relationships");
    await expect(loadGraphData(client, VIEWER)).rejects.toBeInstanceOf(GraphDataError);
  });
});

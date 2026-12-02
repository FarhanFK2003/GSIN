// /graph authentication and data-access boundaries.
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VIEWER, evidenceRows, indicatorRows, relationshipRows, reportRows } from "@/lib/graph/graphFixtures";

vi.mock("server-only", () => ({}));

const state = {
  user: { id: VIEWER, email: "analyst@example.test" } as { id: string; email: string } | null,
  failListing: false,
  adminCreated: 0,
  tables: [] as string[],
};

class RedirectSignal extends Error {}

// Unauthenticated → requireAnalystForPage redirects (as in production) before any data access.
vi.mock("@/lib/supabase/requireAnalyst", () => ({
  requireAnalystForPage: vi.fn(async (path: string) => {
    if (!state.user) throw new RedirectSignal(`redirect:/auth/sign-in?next=${path}`);
    return {
      user: state.user,
      supabase: {
        from: (table: string) => ({
          select: () => {
            state.tables.push(table);
            const chain = {
              order: () => chain,
              limit: async () => {
                if (state.failListing) return { data: null, error: { message: "down" } };
                const rows: Record<string, unknown[]> = {
                  scam_reports: reportRows,
                  evidence_files: evidenceRows,
                  indicators: indicatorRows,
                  relationships: relationshipRows,
                };
                return { data: rows[table] ?? [], error: null };
              },
            };
            return chain;
          },
        }),
      },
    };
  }),
}));
// The graph must never be built with the service-role client.
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    state.adminCreated++;
    throw new Error("service-role client must not be used for the graph");
  }),
}));
vi.mock("@/app/_components/app-header", () => ({ AppHeader: () => createElement("header", null, "header") }));
vi.mock("./investigation-graph", () => ({
  InvestigationGraph: (props: { graph: { reports: unknown[]; relationships: unknown[]; viewerId: string } }) =>
    createElement("div", { "data-graph": `${props.graph.reports.length}/${props.graph.relationships.length}/${props.graph.viewerId}` }),
}));

const { default: GraphPage } = await import("./page");
const { requireAnalystForPage } = await import("@/lib/supabase/requireAnalyst");

beforeEach(() => {
  Object.assign(state, { user: { id: VIEWER, email: "analyst@example.test" }, failListing: false, adminCreated: 0, tables: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/graph", () => {
  it("redirects unauthenticated visitors before reading any data", async () => {
    state.user = null;
    await expect(GraphPage()).rejects.toThrow("redirect:/auth/sign-in?next=/graph");
    expect(state.tables).toEqual([]);
    expect(state.adminCreated).toBe(0);
  });

  it("authenticates with requireAnalystForPage('/graph') and builds the graph from the Analyst's RLS client only", async () => {
    const html = renderToStaticMarkup(await GraphPage());
    expect(requireAnalystForPage).toHaveBeenCalledWith("/graph");
    expect(html).toContain(`data-graph="3/3/${VIEWER}"`);
    expect(state.tables.sort()).toEqual(["evidence_files", "indicators", "relationships", "scam_reports"]);
    expect(state.adminCreated).toBe(0);
  });

  it("shows an error (and no partial graph) when data cannot be loaded", async () => {
    state.failListing = true;
    const html = renderToStaticMarkup(await GraphPage());
    expect(html).toContain("The graph could not be loaded");
    expect(html).not.toContain("data-graph");
  });
});

import type { Metadata } from "next";
import { AppHeader } from "@/app/_components/app-header";
import { loadGraphData } from "@/lib/graph/graphData";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";
import { InvestigationGraph } from "./investigation-graph";

export const metadata: Metadata = { title: "Investigation graph — GSIN" };

// Investigation Graph (Task 10). getUser() via requireAnalystForPage, then an RLS-scoped
// read as the signed-in Analyst; no service-role client is used to build the graph.
export default async function GraphPage() {
  const { user, supabase } = await requireAnalystForPage("/graph");

  let graph;
  try {
    graph = await loadGraphData(supabase, user.id);
  } catch (error) {
    console.error("graph data load failed", { error: error instanceof Error ? error.message : String(error) });
    graph = null;
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AppHeader email={user.email} />
      <main className="mx-auto max-w-7xl px-4 py-6">
        <h1 className="text-xl font-semibold text-white">Investigation graph</h1>
        <p className="mt-1 max-w-prose text-xs text-slate-500">
          Reports and their indicators are nodes; discovered relationships are edges. Connections are investigative
          leads, not legal determinations.
        </p>
        {graph === null ? (
          <p role="alert" className="mt-6 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
            The graph could not be loaded. Please reload the page.
          </p>
        ) : graph.reports.length === 0 ? (
          <p className="mt-6 text-sm text-slate-400">No reports have been submitted yet.</p>
        ) : (
          <InvestigationGraph graph={graph} />
        )}
      </main>
    </div>
  );
}

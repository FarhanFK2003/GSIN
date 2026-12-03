import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/app/_components/app-header";
import { INDICATOR_TYPE_LABELS } from "@/app/reports/[id]/indicator-labels";
import type { Dashboard } from "@/lib/dashboard/buildDashboard";
import { loadDashboard } from "@/lib/dashboard/dashboardData";
import { LEVEL_LABELS, relationshipLevelLabel } from "@/lib/matching/corroborationView";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";
import { ReportSelection } from "./report-selection";

export const metadata: Metadata = { title: "Dashboard — GSIN" };
// Investigation report generation (an AI call of up to 40 s) runs in a Server Action
// invoked from this page.
export const maxDuration = 60;

const utc = (iso: string) => `${new Date(iso).toLocaleString("en-US", { timeZone: "UTC" })} UTC`;

// Investigation Dashboard (Task 13). getUser() via requireAnalystForPage, then RLS-scoped
// reads as the signed-in Analyst; no service-role client.
export default async function DashboardPage() {
  const { user, supabase } = await requireAnalystForPage("/dashboard");

  let dashboard: Dashboard | null;
  try {
    dashboard = await loadDashboard(supabase, user.id);
  } catch (error) {
    console.error("dashboard data load failed", { error: error instanceof Error ? error.message : String(error) });
    dashboard = null;
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AppHeader email={user.email} />
      <main className="mx-auto max-w-5xl px-4 py-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-white">Investigation dashboard</h1>
            <p className="mt-1 text-xs text-slate-500">Findings are investigative leads, not legal determinations.</p>
          </div>
          <Link href="/graph" className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800">
            Open investigation graph
          </Link>
        </div>

        {dashboard === null ? (
          <p role="alert" className="mt-6 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
            The dashboard could not be loaded. Please reload the page.
          </p>
        ) : (
          <DashboardBody dashboard={dashboard} />
        )}
      </main>
    </div>
  );
}

function DashboardBody({ dashboard }: { dashboard: Dashboard }) {
  const titles = new Map(dashboard.reports.map((r) => [r.id, r.title]));
  return (
    <>
      {dashboard.truncated ? <p className="mt-3 text-xs text-amber-300">Showing a subset of the data (MVP display limits).</p> : null}

      <section className="mt-8" aria-labelledby="reports-heading">
        <h2 id="reports-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Scam reports ({dashboard.reports.length})
        </h2>
        {dashboard.reports.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No reports yet. <Link href="/reports/new" className="text-sky-300 underline">Submit a report</Link>.
          </p>
        ) : (
          <ReportSelection
            reports={dashboard.reports}
            relatedGroups={dashboard.relatedGroups}
            links={dashboard.links}
            viewerId={dashboard.viewerId}
          />
        )}
      </section>

      <section className="mt-10" aria-labelledby="relationships-heading">
        <h2 id="relationships-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Recently discovered relationships
        </h2>
        {dashboard.recentRelationships.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No relationships discovered yet.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {dashboard.recentRelationships.map((rel) => (
              <li key={rel.id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {rel.review_status === "needs_review" ? (
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">Needs review — not counted as evidence</span>
                  ) : rel.relationship_type === "similarity_lead" ? (
                    <span className="rounded border border-dashed border-sky-500/50 px-2 py-0.5 text-xs text-sky-300">
                      Potential lead ({rel.similarity_score.toFixed(2)}) — not a confirmed match
                    </span>
                  ) : (
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">Exact match</span>
                  )}
                  <Link href={`/reports/${rel.report_a_id}`} className="text-sky-300 underline">
                    {titles.get(rel.report_a_id)}
                  </Link>
                  <span className="text-slate-500">↔</span>
                  <Link href={`/reports/${rel.report_b_id}`} className="text-sky-300 underline">
                    {titles.get(rel.report_b_id)}
                  </Link>
                </div>
                <p className="mt-1 break-all font-mono text-xs text-slate-300">{rel.shared_normalized_value}</p>
                <p className="mt-1 text-xs text-slate-500">
                  Discovered {utc(rel.discovery_timestamp)} · {relationshipLevelLabel(rel.relationship_type, rel.corroboration_level)}
                </p>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs">
          <Link href="/graph" className="text-sky-300 underline">
            Explore all relationships in the graph
          </Link>
        </p>
      </section>

      <section className="mt-10" aria-labelledby="indicators-heading">
        <h2 id="indicators-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Indicators by corroboration level
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {dashboard.indicatorsByLevel.map((group) => (
            <div key={group.level} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
              <h3 className="text-sm font-medium text-white">
                {LEVEL_LABELS[group.level] ?? group.level} <span className="text-slate-400">({group.count})</span>
              </h3>
              {group.items.length === 0 ? (
                <p className="mt-1 text-xs text-slate-500">None.</p>
              ) : (
                <ul className="mt-2 space-y-1 text-xs">
                  {group.items.map((i) => (
                    <li key={i.id} className="flex flex-wrap gap-x-2">
                      <span className="text-slate-500">{INDICATOR_TYPE_LABELS[i.indicator_type] ?? i.indicator_type}</span>
                      <span className="break-all font-mono text-slate-200">{i.normalized_value ?? i.raw_value}</span>
                      {i.review_status === "flagged" ? <span className="text-amber-300">flagged</span> : null}
                      <Link href={`/reports/${i.report_id}`} className="text-sky-300 underline">
                        {titles.get(i.report_id)}
                      </Link>
                    </li>
                  ))}
                  {group.count > group.items.length ? <li className="text-slate-500">…and {group.count - group.items.length} more</li> : null}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

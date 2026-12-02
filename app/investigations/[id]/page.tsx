import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AppHeader } from "@/app/_components/app-header";
import { INDICATOR_TYPE_LABELS } from "@/app/reports/[id]/indicator-labels";
import { loadInvestigationReport } from "@/lib/investigation/reportLoader";
import { indicatorLabel, relationshipLabel, summarySegments, type ReportView } from "@/lib/investigation/reportView";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";

export const metadata: Metadata = { title: "Investigation report — GSIN" };

const utc = (iso: string) => `${new Date(iso).toLocaleString("en-US", { timeZone: "UTC" })} UTC`;

// Investigation report view (Task 14.2): getUser() via requireAnalystForPage, RLS read.
export default async function InvestigationReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, supabase } = await requireAnalystForPage(`/investigations/${encodeURIComponent(id)}`);
  if (!z.string().uuid().safeParse(id).success) notFound();

  let view: ReportView | null;
  try {
    view = await loadInvestigationReport(supabase, id, user.id);
  } catch (error) {
    console.error("investigation report load failed", { error: error instanceof Error ? error.message : String(error) });
    return (
      <Shell email={user.email}>
        <p role="alert" className="mt-6 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
          The investigation report could not be loaded. Please reload the page.
        </p>
      </Shell>
    );
  }
  if (!view) notFound();
  const titles = new Map(view.sources.map((s) => [s.id, s.title]));

  return (
    <Shell email={user.email}>
      <p className="text-xs uppercase tracking-wider text-slate-500">Investigation report</p>
      <h1 className="mt-1 break-words text-2xl font-semibold text-white">{view.report.title}</h1>
      <p className="mt-2 text-xs text-slate-500">
        Generated {utc(view.report.generatedAt)} by {view.report.createdBy} · {view.sources.length} source reports ·{" "}
        {view.indicators.length} cited indicators
      </p>

      <p role="note" className="mt-4 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
        <strong>Disclaimer.</strong> {view.report.disclaimer}
      </p>

      <div className="mt-4 flex flex-wrap gap-3 text-sm">
        <a
          href={`/investigations/${view.report.id}/download`}
          className="rounded-md bg-cyan-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-cyan-400"
        >
          Download (Markdown)
        </a>
        <Link href="/dashboard" className="rounded-md border border-slate-700 px-3 py-1.5 text-slate-200 hover:bg-slate-800">
          Back to dashboard
        </Link>
      </div>

      <section className="mt-8" aria-labelledby="summary-heading">
        <h2 id="summary-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Summary (AI-generated, cited)
        </h2>
        <div className="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-slate-200">
          {summarySegments(view).map((s, n) =>
            s.kind === "text" ? (
              <span key={n}>{s.text}</span>
            ) : s.kind === "report" ? (
              s.resolved ? (
                <Link key={n} href={`/reports/${s.id}`} className="mx-0.5 rounded bg-sky-500/15 px-1 text-xs text-sky-200 underline" title="Source report">
                  {s.label}
                </Link>
              ) : (
                <span key={n} className="mx-0.5 rounded bg-rose-500/15 px-1 text-xs text-rose-200">{s.label}</span>
              )
            ) : (
              <span
                key={n}
                className={`mx-0.5 rounded px-1 font-mono text-xs ${s.resolved ? "bg-slate-700/60 text-slate-100" : "bg-rose-500/15 text-rose-200"}`}
                title="Cited indicator"
              >
                {s.label}
              </span>
            ),
          )}
        </div>
      </section>

      <section className="mt-8" aria-labelledby="sources-heading">
        <h2 id="sources-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Source reports
        </h2>
        <ul className="mt-2 space-y-1 text-sm">
          {view.sources.map((s) => (
            <li key={s.id}>
              <Link href={`/reports/${s.id}`} className="text-sky-300 underline">
                {s.title}
              </Link>{" "}
              <span className="text-xs text-slate-500">submitted {utc(s.createdAt)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="indicators-heading">
        <h2 id="indicators-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Cited indicators (current status)
        </h2>
        <ul className="mt-2 space-y-1 text-sm">
          {view.indicators.map((i) => (
            <li key={i.id} className="flex flex-wrap gap-x-2">
              <span className="text-slate-500">{INDICATOR_TYPE_LABELS[i.type] ?? i.type}</span>
              <span className="break-all font-mono text-slate-100">{i.normalizedValue ?? i.rawValue}</span>
              <span className="text-xs text-slate-400">{indicatorLabel(i)}</span>
              <Link href={`/reports/${i.reportId}`} className="text-xs text-sky-300 underline">
                {titles.get(i.reportId) ?? "source report"}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="relationships-heading">
        <h2 id="relationships-heading" className="text-sm font-semibold uppercase tracking-wider text-slate-400">
          Relationships between the source reports (current status)
        </h2>
        <ul className="mt-2 space-y-2 text-sm">
          {view.relationships.map((r) => {
            const lead = r.type === "similarity_lead";
            const stale = r.reviewStatus === "needs_review" || r.corroborationLevel === "disputed" || r.corroborationLevel === "invalidated";
            return (
              <li
                key={r.id}
                className={`rounded border p-2 ${stale ? "border-amber-500/40" : lead ? "border-dashed border-sky-500/50" : "border-slate-800"}`}
              >
                <span className="text-slate-300">
                  {titles.get(r.reportAId)} ↔ {titles.get(r.reportBId)}
                </span>
                <span className="ml-2 break-all font-mono text-xs text-slate-200">{r.sharedValue}</span>
                <p className={`text-xs ${stale ? "text-amber-300" : lead ? "text-sky-300" : "text-emerald-300"}`}>{relationshipLabel(r)}</p>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs">
          <Link href="/graph" className="text-sky-300 underline">
            Inspect these connections and their evidence in the graph
          </Link>
        </p>
      </section>
    </Shell>
  );
}

function Shell({ email, children }: { email: string | undefined; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AppHeader email={email} />
      <main className="mx-auto max-w-4xl px-4 py-10">{children}</main>
    </div>
  );
}

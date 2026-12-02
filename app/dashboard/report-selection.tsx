"use client";

// Report selection for an investigation report (Task 13.2). The same rule is checked here
// (instant feedback) and again on the server by requestInvestigationReport.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { requestInvestigationReport } from "@/app/investigations/actions";
import { SELECTION_LIMITS, validateSelection, type DashboardReport } from "@/lib/dashboard/buildDashboard";

const utc = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });

export function ReportSelection({
  reports,
  relatedGroups,
  links,
  viewerId,
}: {
  reports: DashboardReport[];
  relatedGroups: string[][];
  links: [string, string][];
  viewerId: string;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const titles = useMemo(() => new Map(reports.map((r) => [r.id, r.title])), [reports]);
  const readable = useMemo(() => new Set(reports.map((r) => r.id)), [reports]);
  const check = validateSelection(selected, readable, links);
  const unlinked = new Set(!check.ok && check.unlinked ? check.unlinked : []);

  const toggle = (id: string) => {
    setMessage(null);
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  };

  const generate = () =>
    startTransition(async () => {
      setMessage(null);
      const result = await requestInvestigationReport(selected);
      if (result.ok) {
        setMessage({ tone: "info", text: result.duplicate ? "Opening the report you just generated…" : "Report generated. Opening…" });
        router.push(`/investigations/${result.investigationReportId}`);
      } else {
        setMessage({ tone: "error", text: result.error });
      }
    });

  return (
    <div>
      {relatedGroups.length > 0 ? (
        <div className="mt-3">
          <p className="text-xs text-slate-400">Related groups (connected by active relationships):</p>
          <ul className="mt-1 flex flex-wrap gap-2">
            {relatedGroups.map((group, n) => (
              <li key={group.join("|")}>
                <button
                  type="button"
                  disabled={group.length > SELECTION_LIMITS.max}
                  onClick={() => {
                    setMessage(null);
                    setSelected(group);
                  }}
                  className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-60"
                  title={group.map((id) => titles.get(id)).join(", ")}
                >
                  Select group {n + 1} ({group.length} reports){group.length > SELECTION_LIMITS.max ? " — too large" : ""}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-xs text-slate-500">No related reports yet — reports become related when matching finds a shared indicator.</p>
      )}

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="text-xs uppercase tracking-wider text-slate-500">
            <tr>
              <th className="w-10 py-2">
                <span className="sr-only">Select</span>
              </th>
              <th className="py-2">Report</th>
              <th className="py-2">Submitted</th>
              <th className="py-2">Author</th>
              <th className="py-2">Connections</th>
              <th className="py-2">Extraction / matching</th>
            </tr>
          </thead>
          <tbody>
            {reports.map((r) => (
              <tr key={r.id} className={`border-t border-slate-800 ${unlinked.has(r.id) ? "bg-amber-500/5" : ""}`}>
                <td className="py-2">
                  <input
                    type="checkbox"
                    aria-label={`Select ${r.title}`}
                    checked={selected.includes(r.id)}
                    onChange={() => toggle(r.id)}
                    className="h-4 w-4 accent-cyan-500"
                  />
                </td>
                <td className="max-w-xs truncate py-2">
                  <Link href={`/reports/${r.id}`} className="text-sky-300 underline">
                    {r.title}
                  </Link>
                  {unlinked.has(r.id) ? <span className="ml-2 text-xs text-amber-300">not linked to the other selected reports</span> : null}
                </td>
                <td className="py-2 text-slate-400">{utc(r.created_at)}</td>
                <td className="py-2 text-slate-400">{r.analyst_id === viewerId ? "you" : `analyst ${r.analyst_id.slice(0, 8)}`}</td>
                <td className="py-2 text-slate-300">{r.connections}</td>
                <td className="py-2 text-xs text-slate-400">
                  {r.extraction_status} / {r.matching_status}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!check.ok || pending}
          onClick={generate}
          className="rounded-md bg-cyan-500 px-3 py-1.5 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "Generating — this can take up to a minute…" : "Generate investigation report"}
        </button>
        <span className="text-xs text-slate-400" role="status">
          {selected.length} selected (choose {SELECTION_LIMITS.min}–{SELECTION_LIMITS.max} related reports)
          {selected.length > 0 && !check.ok ? ` · ${check.error}` : ""}
        </span>
        {selected.length > 0 ? (
          <button type="button" onClick={() => setSelected([])} className="text-xs text-slate-400 underline">
            Clear
          </button>
        ) : null}
      </div>
      {message ? (
        <p role={message.tone === "error" ? "alert" : "status"} className={`mt-2 text-sm ${message.tone === "error" ? "text-rose-300" : "text-sky-200"}`}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}

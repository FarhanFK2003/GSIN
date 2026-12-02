import type { Metadata } from "next";
import { AppHeader } from "@/app/_components/app-header";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";
import { ReportForm } from "./report-form";

export const metadata: Metadata = { title: "Submit report — GSIN" };
// Evidence finalization (download ≤ 10 MB, validate, hash, extract) runs in Server Actions
// invoked from this page; keep well within the 5-minute reservation lease.
export const maxDuration = 60;

export default async function NewReportPage() {
  const { user } = await requireAnalystForPage("/reports/new");

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AppHeader email={user.email} />
      <main className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold text-white">Submit a scam report</h1>
        <p className="mt-2 text-sm text-slate-400">
          Describe the incident and attach any evidence. Reports without attachments are accepted.
        </p>
        <div className="mt-8 rounded-xl border border-slate-800 bg-slate-900/60 p-6 sm:p-8">
          <ReportForm />
        </div>
      </main>
    </div>
  );
}

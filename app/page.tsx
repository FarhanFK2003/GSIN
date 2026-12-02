import Link from "next/link";
import { AppHeader } from "@/app/_components/app-header";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";

// Protected application shell. Dashboard features are added in later tasks.
export default async function Home() {
  const { user } = await requireAnalystForPage("/");

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AppHeader email={user.email} />

      <main className="mx-auto max-w-5xl px-4 py-12">
        <h1 className="text-2xl font-semibold text-white">Global Scam Intelligence Network</h1>
        <p className="mt-2 max-w-prose text-sm text-slate-400">
          You are signed in as an authorized analyst.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/dashboard"
            className="inline-flex rounded-md bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400"
          >
            Open the dashboard
          </Link>
          <Link
            href="/reports/new"
            className="inline-flex rounded-md border border-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
          >
            Submit a scam report
          </Link>
        </div>
        <p className="mt-8 text-xs text-slate-500">
          Findings are investigative leads, not legal determinations.
        </p>
      </main>
    </div>
  );
}

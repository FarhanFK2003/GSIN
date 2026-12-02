import { GsinMark } from "@/app/_components/gsin-mark";
import { SignOutButton } from "@/app/_components/sign-out-button";
import { requireAnalystForPage } from "@/lib/supabase/requireAnalyst";

// Protected application shell (Task 3). Feature pages are added in later tasks.
export default async function Home() {
  const { user } = await requireAnalystForPage("/");

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <GsinMark className="h-7 w-7 text-cyan-400" />
            <span className="text-sm font-semibold tracking-wide text-white">GSIN</span>
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <span className="truncate text-sm text-slate-400" title={user.email ?? undefined}>
              {user.email}
            </span>
            <SignOutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-12">
        <h1 className="text-2xl font-semibold text-white">Global Scam Intelligence Network</h1>
        <p className="mt-2 max-w-prose text-sm text-slate-400">
          You are signed in as an authorized analyst. Investigation features will appear here.
        </p>
        <p className="mt-6 text-xs text-slate-500">
          Findings are investigative leads, not legal determinations.
        </p>
      </main>
    </div>
  );
}

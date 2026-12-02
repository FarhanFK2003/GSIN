import Link from "next/link";
import { GsinMark } from "@/app/_components/gsin-mark";
import { SignOutButton } from "@/app/_components/sign-out-button";

export function AppHeader({ email }: { email: string | undefined }) {
  return (
    <header className="border-b border-slate-800">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-5">
          <Link href="/" className="flex items-center gap-2.5">
            <GsinMark className="h-7 w-7 text-cyan-400" />
            <span className="text-sm font-semibold tracking-wide text-white">GSIN</span>
          </Link>
          <nav className="flex gap-4 text-sm">
            <Link href="/dashboard" className="text-slate-300 hover:text-white">
              Dashboard
            </Link>
            <Link href="/reports/new" className="text-slate-300 hover:text-white">
              Submit report
            </Link>
            <Link href="/graph" className="text-slate-300 hover:text-white">
              Graph
            </Link>
          </nav>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate text-sm text-slate-400" title={email}>
            {email}
          </span>
          <SignOutButton />
        </div>
      </div>
    </header>
  );
}

"use client";

import Link from "next/link";

// Route error boundary. Shows a generic message only — error details stay in server logs.
export default function GlobalRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <div role="alert" className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900/70 p-6">
        <h1 className="text-lg font-semibold text-white">Something went wrong</h1>
        <p className="mt-2 text-sm text-slate-400">
          The page could not be loaded. Try again, or return to sign in if the problem persists.
        </p>
        {error.digest ? (
          <p className="mt-2 font-mono text-xs text-slate-500">Reference: {error.digest}</p>
        ) : null}
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={reset}
            className="rounded-md bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400"
          >
            Try again
          </button>
          <Link
            href="/auth/sign-in"
            className="rounded-md border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800"
          >
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}

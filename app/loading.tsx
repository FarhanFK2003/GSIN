export default function Loading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400"
    >
      <span
        aria-hidden="true"
        className="mr-3 h-5 w-5 animate-spin rounded-full border-2 border-slate-700 border-t-cyan-400"
      />
      <span className="text-sm">Loading…</span>
    </div>
  );
}

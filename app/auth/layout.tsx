import { GsinMark } from "@/app/_components/gsin-mark";

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-md">
          <div className="mb-8 flex flex-col items-center text-center">
            <GsinMark className="h-12 w-12 text-cyan-400" />
            <p className="mt-4 text-xs font-semibold uppercase tracking-[0.25em] text-cyan-400">
              GSIN
            </p>
            <h1 className="mt-1 text-xl font-semibold text-white">
              Global Scam Intelligence Network
            </h1>
            <p className="mt-2 text-sm text-slate-400">Restricted to authorized analysts.</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 shadow-2xl shadow-black/40 sm:p-8">
            {children}
          </div>
        </div>
      </main>
      <footer className="px-4 pb-6 text-center text-xs text-slate-500">
        Findings are investigative leads, not legal determinations.
      </footer>
    </div>
  );
}

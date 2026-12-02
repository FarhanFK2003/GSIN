"use client";

// Owner-only recovery for accepted TXT/CSV/PDF evidence whose text extraction never
// completed. Idempotent on the server; the cleanup cron performs the same recovery.
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { retryEvidenceTextExtraction } from "@/app/evidence/actions";

export function RetryExtractionButton({ evidenceFileId }: { evidenceFileId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await retryEvidenceTextExtraction(evidenceFileId);
            if (result.ok) router.refresh();
            else setError(result.error);
          })
        }
        className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
      >
        {pending ? "Extracting…" : "Retry text extraction"}
      </button>
      {error ? (
        <span role="alert" className="text-xs text-rose-300">
          {error}
        </span>
      ) : null}
    </span>
  );
}

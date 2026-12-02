"use client";

// Owner-only Retry Matching (Task 7.2). Idempotent on the server.
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { retryMatching } from "@/app/matching/actions";

export function RetryMatchingButton({ reportId }: { reportId: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setMessage(null);
            const result = await retryMatching(reportId);
            setMessage(result.ok ? { ok: true, text: result.message } : { ok: false, text: result.error });
            router.refresh();
          })
        }
        className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
      >
        {pending ? "Matching…" : "Retry matching"}
      </button>
      {message ? (
        <span role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-emerald-300" : "text-rose-300"}`}>
          {message.text}
        </span>
      ) : null}
    </span>
  );
}

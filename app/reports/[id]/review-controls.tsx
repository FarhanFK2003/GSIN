"use client";

// Explicit Analyst corroboration decisions (Task 8). Rendered only for an author of the
// involved report; the server re-checks authorization and the transition rules.
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { reviewCorroboration } from "@/app/matching/actions";

type Decision = "human-reviewed" | "disputed" | "invalidated";

export function ReviewControls({
  targetType,
  targetId,
  level,
  canConfirm,
  isLead = false,
}: {
  targetType: "indicator" | "relationship";
  targetId: string;
  level: string;
  canConfirm: boolean;
  /** A similarity lead can be reviewed but never becomes a confirmed match (Req 4.2, 10.1). */
  isLead?: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const final = level === "disputed" || level === "invalidated";

  const act = (decision: Decision) =>
    startTransition(async () => {
      setError(null);
      const result = await reviewCorroboration({ targetType, targetId, decision });
      if (result.ok) router.refresh();
      else setError(result.error);
    });

  const button = "rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-60";
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {canConfirm && !final && level !== "human-reviewed" ? (
        <button type="button" disabled={pending} onClick={() => act("human-reviewed")} className={button}>
          {isLead ? "Mark reviewed (stays a potential lead, not a confirmed match)" : "Confirm (human review)"}
        </button>
      ) : null}
      {level !== "disputed" && level !== "invalidated" ? (
        <button type="button" disabled={pending} onClick={() => act("disputed")} className={button}>
          Dispute
        </button>
      ) : null}
      {level !== "invalidated" ? (
        <button type="button" disabled={pending} onClick={() => act("invalidated")} className={button}>
          Invalidate
        </button>
      ) : null}
      {error ? (
        <span role="alert" className="text-xs text-rose-300">
          {error}
        </span>
      ) : null}
    </span>
  );
}

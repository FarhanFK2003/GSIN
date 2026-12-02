"use client";

// Owner-only indicator controls (Task 5.4): run/retry AI extraction, manual entry and
// correction. All authorization is enforced on the server.
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { addManualIndicator, editIndicator } from "@/app/indicators/actions";
import { INDICATOR_TYPE_LABELS } from "./indicator-labels";

const buttonClass =
  "rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60";
const inputClass =
  "rounded-md border border-slate-700 bg-slate-950/60 px-2 py-1.5 text-sm text-white outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-400/30 disabled:opacity-60";

/** Calls the retry endpoint (POST /api/extract/retry/[reportId]). */
export function RunExtractionButton({ reportId, label }: { reportId: string; label: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        className={buttonClass}
        onClick={() =>
          startTransition(async () => {
            setMessage(null);
            try {
              const response = await fetch(`/api/extract/retry/${reportId}`, { method: "POST" });
              const body = (await response.json().catch(() => ({}))) as { error?: string; indicatorsAdded?: number };
              if (!response.ok) setMessage(body.error ?? "Extraction could not run.");
              else setMessage(`Extraction finished — ${body.indicatorsAdded ?? 0} new indicator(s).`);
            } catch {
              setMessage("Extraction could not run. Check your connection.");
            }
            router.refresh();
          })
        }
      >
        {pending ? "Extracting…" : label}
      </button>
      {message ? (
        <span role="status" className="text-xs text-slate-400">
          {message}
        </span>
      ) : null}
    </span>
  );
}

export function ManualIndicatorForm({
  reportId,
  evidence,
}: {
  reportId: string;
  evidence: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [type, setType] = useState<string>("url");
  const [value, setValue] = useState("");
  const [evidenceFileId, setEvidenceFileId] = useState("");
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const result = await addManualIndicator({ reportId, type, value, evidenceFileId });
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      setMessage(
        result.status === "duplicate"
          ? { tone: "info", text: "That indicator is already recorded for this source." }
          : null,
      );
      setValue("");
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-2">
      <label className="text-xs text-slate-400">
        Type
        <select
          value={type}
          onChange={(e) => setType(e.target.value)}
          disabled={pending}
          className={`mt-1 block ${inputClass}`}
        >
          {Object.entries(INDICATOR_TYPE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="min-w-0 flex-1 text-xs text-slate-400">
        Value
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={pending}
          className={`mt-1 block w-full font-mono ${inputClass}`}
        />
      </label>
      <label className="text-xs text-slate-400">
        Source
        <select
          value={evidenceFileId}
          onChange={(e) => setEvidenceFileId(e.target.value)}
          disabled={pending}
          className={`mt-1 block max-w-48 ${inputClass}`}
        >
          <option value="">Report text</option>
          {evidence.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={pending || value.trim() === ""} className={buttonClass}>
        {pending ? "Adding…" : "Add indicator"}
      </button>
      {message ? (
        <p role={message.tone === "error" ? "alert" : "status"} className={`w-full text-xs ${message.tone === "error" ? "text-rose-300" : "text-slate-400"}`}>
          {message.text}
        </p>
      ) : null}
    </form>
  );
}

export function EditIndicator({ indicatorId, currentValue }: { indicatorId: string; currentValue: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(currentValue);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!editing) {
    return (
      <button type="button" className="text-xs text-cyan-400 hover:text-cyan-300" onClick={() => setEditing(true)}>
        Correct value
      </button>
    );
  }

  return (
    <form
      noValidate
      className="mt-2 flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await editIndicator(indicatorId, value);
          if (!result.ok) {
            setError(result.error);
            return;
          }
          setEditing(false);
          setError(null);
          router.refresh();
        });
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        disabled={pending}
        aria-label="Corrected value"
        className={`min-w-0 flex-1 font-mono ${inputClass}`}
      />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "Saving…" : "Save correction"}
      </button>
      <button type="button" disabled={pending} className={buttonClass} onClick={() => setEditing(false)}>
        Cancel
      </button>
      {error ? (
        <p role="alert" className="w-full text-xs text-rose-300">
          {error}
        </p>
      ) : null}
    </form>
  );
}

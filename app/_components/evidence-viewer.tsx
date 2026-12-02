"use client";

// Evidence viewer (Task 4.5), reusable from report pages and (later) graph detail panels.
// Requests a fresh 60-second signed URL on demand; the URL is never stored or prefetched.
import { useState, useTransition } from "react";
import { getEvidenceSignedUrl } from "@/app/evidence/actions";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif"]);

export function EvidenceViewer({
  evidenceFileId,
  fileName,
  mimeType,
}: {
  evidenceFileId: string;
  fileName: string;
  mimeType: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const isImage = IMAGE_TYPES.has(mimeType);

  function open() {
    setError(null);
    startTransition(async () => {
      const result = await getEvidenceSignedUrl(evidenceFileId);
      if (result.ok) {
        setUrl(result.url);
      } else {
        setUrl(null);
        setError(result.error);
      }
    });
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={open}
          disabled={pending}
          className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
        >
          {pending ? "Preparing secure link…" : url ? "Refresh link" : "View evidence"}
        </button>
        {url && !isImage ? (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-cyan-400 hover:text-cyan-300"
          >
            Open {fileName} (link expires in 60 s)
          </a>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-rose-300">
          {error}
        </p>
      ) : null}
      {url && isImage ? (
        // Short-lived signed URL on the Supabase origin: not suitable for next/image optimization.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt={`Evidence: ${fileName}`}
          referrerPolicy="no-referrer"
          className="mt-3 max-h-96 rounded border border-slate-800"
        />
      ) : null}
    </div>
  );
}

"use client";

// File selection list with per-file upload status. Shared by the report form and the
// owner-only "Add evidence" panel.
import { useRef } from "react";
import type { FileUploadStatus } from "@/lib/evidence/uploadClient";
import { EVIDENCE_ACCEPT_ATTRIBUTE } from "@/lib/storage/fileValidation";

const STATUS_LABEL: Record<FileUploadStatus, string> = {
  waiting: "Waiting",
  uploading: "Uploading…",
  verifying: "Verifying…",
  done: "Accepted",
  failed: "Failed",
};
const STATUS_STYLE: Record<FileUploadStatus, string> = {
  waiting: "text-slate-500",
  uploading: "text-cyan-300",
  verifying: "text-cyan-300",
  done: "text-emerald-300",
  failed: "text-rose-300",
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EvidenceFilePicker({
  id,
  files,
  onChange,
  statuses,
  disabled,
  maxFiles,
}: {
  id: string;
  files: File[];
  onChange: (files: File[]) => void;
  statuses?: Record<number, FileUploadStatus>;
  disabled?: boolean;
  maxFiles: number;
}) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <div>
      <p className="text-xs text-slate-500">
        PNG, JPEG, GIF, PDF, TXT or CSV — up to {maxFiles} file{maxFiles === 1 ? "" : "s"}, 10 MB each.
      </p>
      <label
        htmlFor={id}
        className={`mt-2 inline-flex rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 ${
          disabled ? "opacity-60" : "cursor-pointer hover:bg-slate-800"
        }`}
      >
        Add files
      </label>
      <input
        ref={input}
        id={id}
        type="file"
        multiple
        accept={EVIDENCE_ACCEPT_ATTRIBUTE}
        disabled={disabled}
        onChange={(e) => {
          if (e.target.files) onChange([...files, ...Array.from(e.target.files)]);
          if (input.current) input.current.value = "";
        }}
        className="sr-only"
      />
      {files.length > 0 ? (
        <ul className="mt-3 divide-y divide-slate-800 rounded-md border border-slate-800">
          {files.map((file, index) => {
            const status = statuses?.[index];
            return (
              <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 truncate text-slate-200" title={file.name}>
                  {file.name}
                </span>
                <span className="flex shrink-0 items-center gap-3 text-slate-500">
                  {formatBytes(file.size)}
                  {status ? (
                    <span className={STATUS_STYLE[status]} aria-live="polite">
                      {STATUS_LABEL[status]}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onChange(files.filter((_, i) => i !== index))}
                      disabled={disabled}
                      className="text-slate-400 hover:text-rose-300"
                      aria-label={`Remove ${file.name}`}
                    >
                      Remove
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

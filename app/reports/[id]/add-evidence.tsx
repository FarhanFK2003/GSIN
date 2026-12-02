"use client";

// Owner-only "Add evidence" (Task 4.4): same direct-upload flow as report submission.
// The server re-checks ownership and the ten-file limit; this UI is a convenience only.
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { authorizeEvidenceUploads } from "@/app/evidence/actions";
import { extractReportIndicators } from "@/app/indicators/actions";
import { EvidenceFilePicker } from "@/app/_components/evidence-file-picker";
import { Alert, SubmitButton } from "@/app/auth/_components/form-controls";
import { manifestOf, precheckFiles } from "@/lib/evidence/clientFileCheck";
import { uploadAndFinalize, type FileUploadStatus } from "@/lib/evidence/uploadClient";

export function AddEvidence({ reportId, remainingSlots }: { reportId: string; remainingSlots: number }) {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [statuses, setStatuses] = useState<Record<number, FileUploadStatus>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || files.length === 0) return;
    setErrors([]);
    startTransition(async () => {
      if (files.length > remainingSlots) {
        setErrors([`This report can take ${remainingSlots} more file${remainingSlots === 1 ? "" : "s"}.`]);
        return;
      }
      const local = await precheckFiles(files);
      if (local.length > 0) {
        setErrors(local);
        return;
      }

      const authorized = await authorizeEvidenceUploads(reportId, files.map(manifestOf));
      if (!authorized.ok) {
        setErrors([authorized.error, ...(authorized.fileErrors ?? [])]);
        return;
      }
      setStatuses(Object.fromEntries(authorized.uploads.map((g) => [g.fileIndex, "waiting" as FileUploadStatus])));
      const outcomes = await uploadAndFinalize(files, authorized.uploads, {
        onStatus: (index, status) => setStatuses((s) => ({ ...s, [index]: status })),
      });

      const failed = [...authorized.fileErrors, ...outcomes.filter((o) => !o.ok).map((o) => o.error ?? "Upload failed.")];
      // Re-run extraction so the new evidence contributes indicators (idempotent).
      if (outcomes.some((o) => o.ok)) await extractReportIndicators(reportId).catch(() => null);
      setErrors(failed);
      setFiles([]);
      setStatuses({});
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} noValidate className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
      <h3 className="text-sm font-semibold text-white">Add evidence</h3>
      <div className="mt-2">
        <EvidenceFilePicker
          id="add-evidence"
          files={files}
          onChange={setFiles}
          statuses={statuses}
          disabled={pending}
          maxFiles={remainingSlots}
        />
      </div>
      {errors.length > 0 ? (
        <div className="mt-3">
          <Alert tone="error">
            <ul className="space-y-1">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="mt-3 sm:w-56">
          <SubmitButton pending={pending} label="Upload files" pendingLabel="Uploading…" />
        </div>
      ) : null}
    </form>
  );
}

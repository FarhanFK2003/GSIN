"use client";

// Report submission (Task 4.4): create the report (text fields + file claims only), then
// upload each file directly to Storage and finalize it on the server. Navigates to the
// report when every file was accepted; otherwise shows per-file errors (missing files can
// be added from the report page).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { EvidenceFilePicker } from "@/app/_components/evidence-file-picker";
import { Alert, SubmitButton } from "@/app/auth/_components/form-controls";
import { extractReportIndicators } from "@/app/indicators/actions";
import { createReport, type CreateReportField } from "@/app/reports/actions";
import { manifestOf, precheckFiles } from "@/lib/evidence/clientFileCheck";
import { uploadAndFinalize, type FileUploadStatus } from "@/lib/evidence/uploadClient";
import { validateReportSubmission } from "@/lib/reports/reportValidation";
import { MAX_EVIDENCE_FILES_PER_REPORT } from "@/lib/storage/fileValidation";

const inputClass =
  "mt-1.5 block w-full rounded-md border bg-slate-950/60 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none transition focus:ring-2 disabled:opacity-60";
const okBorder = "border-slate-700 focus:border-cyan-400 focus:ring-cyan-400/30";
const errBorder = "border-rose-500 focus:border-rose-400 focus:ring-rose-500/30";

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="mt-1.5 text-xs text-rose-300">
      {message}
    </p>
  ) : null;
}

type Phase =
  | { kind: "editing" }
  | { kind: "uploading"; reportId: string }
  | { kind: "extracting"; reportId: string }
  | { kind: "partial"; reportId: string; errors: string[] };

export function ReportForm() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [manualUrls, setManualUrls] = useState("");
  const [manualPhones, setManualPhones] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [statuses, setStatuses] = useState<Record<number, FileUploadStatus>>({});
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CreateReportField, string>>>({});
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const [pending, startTransition] = useTransition();
  const busy = pending || phase.kind === "uploading" || phase.kind === "extracting";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFormError(null);

    startTransition(async () => {
      // Fast local checks (the server re-validates claims and, later, the actual bytes).
      const local = validateReportSubmission({ title, description, manualUrls, manualPhones });
      const localFileErrors =
        files.length > MAX_EVIDENCE_FILES_PER_REPORT
          ? [`Attach at most ${MAX_EVIDENCE_FILES_PER_REPORT} files.`]
          : await precheckFiles(files);
      if (!local.success || localFileErrors.length > 0) {
        setFieldErrors(local.success ? {} : local.fieldErrors);
        setFileErrors(localFileErrors);
        return;
      }

      const formData = new FormData();
      formData.set("title", title);
      formData.set("description", description);
      formData.set("manualUrls", manualUrls);
      formData.set("manualPhones", manualPhones);
      formData.set("evidenceManifests", JSON.stringify(files.map(manifestOf)));

      let result;
      try {
        result = await createReport(formData);
      } catch {
        setFormError("The report could not be submitted. Please try again.");
        return;
      }
      if (result.status === "error") {
        setFieldErrors(result.fieldErrors ?? {});
        setFileErrors(result.fileErrors ?? []);
        setFormError(result.formError ?? null);
        return;
      }

      setFieldErrors({});
      setFileErrors([]);
      const { reportId, uploads } = result;
      setPhase({ kind: "uploading", reportId });
      setStatuses(Object.fromEntries(uploads.map((g) => [g.fileIndex, "waiting" as FileUploadStatus])));

      const outcomes = await uploadAndFinalize(files, uploads, {
        onStatus: (index, status) => setStatuses((s) => ({ ...s, [index]: status })),
      });
      const errors = [...result.fileErrors, ...outcomes.filter((o) => !o.ok).map((o) => o.error ?? "Upload failed.")];

      // AI indicator extraction over the report and accepted evidence. Failures are recorded
      // on the report (with a retry button there) and never block the submission.
      setPhase({ kind: "extracting", reportId });
      await extractReportIndicators(reportId).catch(() => null);

      if (errors.length === 0) {
        router.push(`/reports/${reportId}`);
        return;
      }
      setPhase({ kind: "partial", reportId, errors });
    });
  }

  if (phase.kind === "partial") {
    return (
      <div className="space-y-4">
        <Alert tone="info">The report was saved, but some evidence files were not accepted:</Alert>
        <ul className="list-disc space-y-1 pl-5 text-sm text-rose-200">
          {phase.errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
        <p className="text-sm text-slate-400">You can add the missing files from the report page.</p>
        <Link
          href={`/reports/${phase.reportId}`}
          className="inline-flex rounded-md bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400"
        >
          View report
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      {formError ? <Alert tone="error">{formError}</Alert> : null}

      <div>
        <label htmlFor="title" className="block text-sm font-medium text-slate-200">
          Title <span className="text-rose-300">*</span>
        </label>
        <input
          id="title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          disabled={busy}
          aria-invalid={fieldErrors.title ? true : undefined}
          aria-describedby={fieldErrors.title ? "title-error" : undefined}
          className={`${inputClass} ${fieldErrors.title ? errBorder : okBorder}`}
        />
        <FieldError id="title-error" message={fieldErrors.title} />
      </div>

      <div>
        <label htmlFor="description" className="block text-sm font-medium text-slate-200">
          Description <span className="text-rose-300">*</span>
        </label>
        <textarea
          id="description"
          rows={8}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={busy}
          aria-invalid={fieldErrors.description ? true : undefined}
          aria-describedby={fieldErrors.description ? "description-error" : "description-hint"}
          className={`${inputClass} ${fieldErrors.description ? errBorder : okBorder}`}
        />
        {fieldErrors.description ? (
          <FieldError id="description-error" message={fieldErrors.description} />
        ) : (
          <p id="description-hint" className="mt-1.5 text-xs text-slate-500">
            What happened, how the victim was contacted, and any amounts or dates.
          </p>
        )}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div>
          <label htmlFor="manualUrls" className="block text-sm font-medium text-slate-200">
            Websites / URLs
          </label>
          <textarea
            id="manualUrls"
            rows={4}
            value={manualUrls}
            onChange={(e) => setManualUrls(e.target.value)}
            disabled={busy}
            placeholder="One per line"
            aria-invalid={fieldErrors.manualUrls ? true : undefined}
            aria-describedby={fieldErrors.manualUrls ? "manualUrls-error" : undefined}
            className={`${inputClass} font-mono ${fieldErrors.manualUrls ? errBorder : okBorder}`}
          />
          <FieldError id="manualUrls-error" message={fieldErrors.manualUrls} />
        </div>
        <div>
          <label htmlFor="manualPhones" className="block text-sm font-medium text-slate-200">
            Phone numbers
          </label>
          <textarea
            id="manualPhones"
            rows={4}
            value={manualPhones}
            onChange={(e) => setManualPhones(e.target.value)}
            disabled={busy}
            placeholder="One per line, e.g. +1 555 0147"
            aria-invalid={fieldErrors.manualPhones ? true : undefined}
            aria-describedby={fieldErrors.manualPhones ? "manualPhones-error" : undefined}
            className={`${inputClass} font-mono ${fieldErrors.manualPhones ? errBorder : okBorder}`}
          />
          <FieldError id="manualPhones-error" message={fieldErrors.manualPhones} />
        </div>
      </div>

      <div>
        <span className="block text-sm font-medium text-slate-200">Evidence files</span>
        <EvidenceFilePicker
          id="evidence"
          files={files}
          onChange={setFiles}
          statuses={statuses}
          disabled={busy}
          maxFiles={MAX_EVIDENCE_FILES_PER_REPORT}
        />
        <FieldError id="evidence-error" message={fieldErrors.evidence} />
        {fileErrors.length > 0 ? (
          <ul role="alert" className="mt-2 space-y-1 text-xs text-rose-300">
            {fileErrors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="sm:w-56">
        <SubmitButton
          pending={busy}
          label="Submit report"
          pendingLabel={
            phase.kind === "uploading" ? "Uploading evidence…" : phase.kind === "extracting" ? "Extracting indicators…" : "Submitting…"
          }
        />
      </div>
    </form>
  );
}

"use server";

// Evidence Server Actions (Tasks 4.2 / 4.5). No file bytes are accepted here: browsers
// upload directly to the private quarantine bucket with a signed upload token; these
// actions only authorize, finalize (server-side verification of the actual bytes) and
// issue 60-second signed download URLs for accepted evidence.
import { z } from "zod";
import {
  authorizeUploadsAsReportOwner,
  cancelUploadAsAnalyst,
  finalizeUploadAsAnalyst,
  manifestListSchema,
  validateManifests,
} from "@/lib/evidence/evidenceUploads";
import type { FinalizeUploadResult, UploadGrant } from "@/lib/evidence/uploadTypes";
import { MAX_EVIDENCE_FILES_PER_REPORT } from "@/lib/storage/fileValidation";
import {
  createEvidenceSignedUrl,
  RECOVERABLE_EXTRACTION_PATHS,
  recoverTextExtraction,
  type PendingExtractionRow,
} from "@/lib/storage/storageService";
import { ForbiddenError, UnauthorizedError, withAuthorizedAdmin } from "@/lib/supabase/requireAnalyst";

const uuid = z.string().uuid();

// ---- Download (accepted evidence only) -------------------------------------------------
export type EvidenceUrlResult =
  | { ok: true; url: string; expiresInSeconds: number }
  | { ok: false; error: string };

export async function getEvidenceSignedUrl(evidenceFileId: unknown): Promise<EvidenceUrlResult> {
  const parsed = uuid.safeParse(evidenceFileId);
  if (!parsed.success) return { ok: false, error: "Invalid evidence reference." };

  // The path comes from an evidence_files row readable by this Analyst (RLS) — an object
  // without metadata is never signed.
  const found: { storagePath?: string } = {};
  try {
    return await withAuthorizedAdmin(
      async ({ supabase }) => {
        const { data } = await supabase
          .from("evidence_files")
          .select("storage_path")
          .eq("id", parsed.data)
          .maybeSingle();
        found.storagePath = data?.storage_path ?? undefined;
        return Boolean(found.storagePath);
      },
      (admin) => createEvidenceSignedUrl(admin, found.storagePath as string),
    );
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return { ok: false, error: "Your session has expired. Sign in again." };
    }
    if (error instanceof ForbiddenError) {
      return { ok: false, error: "Evidence file not found." };
    }
    console.error("evidence signed URL failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, error: "The evidence file could not be opened. Please try again." };
  }
}

// ---- Upload authorization (owner-only "Add evidence") ----------------------------------
export type AuthorizeUploadsResult =
  | { ok: true; uploads: UploadGrant[]; fileErrors: string[] }
  | { ok: false; error: string; fileErrors?: string[] };

export async function authorizeEvidenceUploads(
  reportId: unknown,
  manifests: unknown,
): Promise<AuthorizeUploadsResult> {
  const parsedReport = uuid.safeParse(reportId);
  if (!parsedReport.success) return { ok: false, error: "Invalid report reference." };
  const parsedManifests = manifestListSchema.safeParse(manifests);
  if (!parsedManifests.success) {
    return { ok: false, error: `Select between 1 and ${MAX_EVIDENCE_FILES_PER_REPORT} files.` };
  }

  const { valid, errors } = validateManifests(parsedManifests.data);
  if (errors.length > 0) return { ok: false, error: "Some files cannot be uploaded.", fileErrors: errors };

  const { grants, errors: authErrors } = await authorizeUploadsAsReportOwner(parsedReport.data, valid);
  return { ok: true, uploads: grants, fileErrors: authErrors };
}

// ---- Finalization / cancellation -------------------------------------------------------
export async function finalizeEvidenceUpload(uploadId: unknown): Promise<FinalizeUploadResult> {
  const parsed = uuid.safeParse(uploadId);
  if (!parsed.success) return { ok: false, retryable: false, error: "Invalid upload reference." };
  return finalizeUploadAsAnalyst(parsed.data);
}

export async function cancelEvidenceUpload(uploadId: unknown): Promise<void> {
  const parsed = uuid.safeParse(uploadId);
  if (parsed.success) await cancelUploadAsAnalyst(parsed.data);
}

// ---- Text-extraction recovery (owner-triggered; the cron job does the same) ------------
export type RetryExtractionResult = { ok: true; status: string } | { ok: false; error: string };

export async function retryEvidenceTextExtraction(evidenceFileId: unknown): Promise<RetryExtractionResult> {
  const parsed = uuid.safeParse(evidenceFileId);
  if (!parsed.success) return { ok: false, error: "Invalid evidence reference." };

  const found: { row?: PendingExtractionRow } = {};
  try {
    const outcome = await withAuthorizedAdmin(
      async ({ supabase, user }) => {
        // RLS-scoped read of the accepted evidence row, then report-owner check.
        const { data: row } = await supabase
          .from("evidence_files")
          .select("id, report_id, storage_path, mime_type, content_hash, extraction_status, extraction_path")
          .eq("id", parsed.data)
          .maybeSingle();
        if (
          !row ||
          row.extraction_status !== "pending" ||
          !(RECOVERABLE_EXTRACTION_PATHS as readonly string[]).includes(row.extraction_path ?? "")
        ) {
          return false;
        }
        const { data: report } = await supabase
          .from("scam_reports")
          .select("analyst_id")
          .eq("id", row.report_id)
          .maybeSingle();
        if (report?.analyst_id !== user.id) return false;
        found.row = row as PendingExtractionRow;
        return true;
      },
      (admin) => recoverTextExtraction(admin, found.row as PendingExtractionRow),
    );
    if (outcome === "error") return { ok: false, error: "Text extraction could not run. Please try again later." };
    return { ok: true, status: outcome };
  } catch (error) {
    if (error instanceof UnauthorizedError) return { ok: false, error: "Your session has expired. Sign in again." };
    if (error instanceof ForbiddenError) {
      return { ok: false, error: "Nothing to retry for this file." };
    }
    console.error("text extraction retry failed", { error: error instanceof Error ? error.message : String(error) });
    return { ok: false, error: "Text extraction could not run. Please try again later." };
  }
}

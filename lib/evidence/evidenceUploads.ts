// Analyst-facing evidence upload operations, each behind withAuthorizedAdmin
// (SSR client → getUser() → operation authorization → service-role client). Server-only.
// Shared by the createReport and evidence Server Actions.
import "server-only";
import { z } from "zod";
import type { FinalizeUploadResult, EvidenceManifest, UploadGrant } from "@/lib/evidence/uploadTypes";
import { getExtractionProvider, toImageTextExtractor } from "@/lib/extraction/providerFactory";
import { MAX_EVIDENCE_FILES_PER_REPORT, validateEvidenceManifest } from "@/lib/storage/fileValidation";
import {
  authorizeEvidenceUploads,
  cancelEvidenceUpload,
  finalizeEvidenceUpload,
  type ValidatedManifest,
} from "@/lib/storage/storageService";
import { ForbiddenError, UnauthorizedError, withAuthorizedAdmin } from "@/lib/supabase/requireAnalyst";

export const SESSION_EXPIRED = "Your session has expired. Sign in again.";

/** Shape of the browser's file claims (names, types, sizes — never bytes). */
export const manifestListSchema = z
  .array(
    z.object({
      name: z.string().max(1024),
      type: z.string().max(255),
      size: z.number().int().nonnegative(),
    }),
  )
  .min(1)
  .max(MAX_EVIDENCE_FILES_PER_REPORT);

/** Validates browser claims; returns validated manifests (with their index) and errors. */
export function validateManifests(manifests: EvidenceManifest[]): {
  valid: ValidatedManifest[];
  errors: string[];
} {
  const valid: ValidatedManifest[] = [];
  const errors: string[] = [];
  manifests.forEach((manifest, fileIndex) => {
    const result = validateEvidenceManifest(manifest);
    if (result.ok) valid.push({ fileIndex, ...result });
    else errors.push(result.error);
  });
  return { valid, errors };
}

export async function authorizeUploadsAsReportOwner(
  reportId: string,
  manifests: ValidatedManifest[],
): Promise<{ grants: UploadGrant[]; errors: string[] }> {
  try {
    return await withAuthorizedAdmin(
      async ({ supabase, user }) => {
        // Operation authorization: only the report's author may add evidence (also
        // re-checked inside reserve_evidence_upload, in the same transaction).
        const { data } = await supabase.from("scam_reports").select("analyst_id").eq("id", reportId).maybeSingle();
        return data?.analyst_id === user.id;
      },
      (admin, { user }) => authorizeEvidenceUploads(admin, reportId, user.id, manifests),
    );
  } catch (error) {
    const reason =
      error instanceof UnauthorizedError
        ? SESSION_EXPIRED
        : error instanceof ForbiddenError
          ? "Only the report author can add evidence."
          : "Evidence uploads are unavailable. Please try again.";
    if (!(error instanceof UnauthorizedError) && !(error instanceof ForbiddenError)) {
      console.error("evidence upload authorization failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { grants: [], errors: manifests.map((m) => `${m.originalFilename}: ${reason}`) };
  }
}

export async function finalizeUploadAsAnalyst(uploadId: string): Promise<FinalizeUploadResult> {
  try {
    // Ownership of the reservation is enforced atomically by claim_evidence_upload with
    // the getUser() id; no user-key read of reservations exists to pre-check it.
    // Images are transcribed once, here, when the AI provider is configured (Task 5); the
    // text is stored and reused by indicator extraction. Without configuration they stay
    // 'pending' and the report-level extraction run (or its retry) transcribes them later.
    const provider = getExtractionProvider();
    const options = provider.ok ? { imageExtractor: toImageTextExtractor(provider.provider) } : {};
    return await withAuthorizedAdmin(
      () => true,
      (admin, { user }) => finalizeEvidenceUpload(admin, uploadId, user.id, options),
    );
  } catch (error) {
    if (error instanceof UnauthorizedError) return { ok: false, retryable: false, error: SESSION_EXPIRED };
    console.error("evidence finalization failed", { error: error instanceof Error ? error.message : String(error) });
    return { ok: false, retryable: true, error: "The file could not be verified. Please try again." };
  }
}

export async function cancelUploadAsAnalyst(uploadId: string): Promise<void> {
  try {
    await withAuthorizedAdmin(
      () => true,
      (admin, { user }) => cancelEvidenceUpload(admin, uploadId, user.id),
    );
  } catch {
    // Best effort: an uncancelled reservation simply expires after 15 minutes.
  }
}

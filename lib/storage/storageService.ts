// Evidence storage service (Task 4.2; design.md "Evidence Upload Lifecycle"). Server-only.
// Every function receives the service-role client from an authorization guard
// (`withAuthorizedAdmin` for Analysts, `withCronAuthorizedAdmin` for the cleanup job).
//
// Browser bytes never pass through here: browsers upload to the private quarantine
// bucket with a signed upload token. Finalization downloads those bytes from Storage,
// re-validates them, hashes them, writes the verified copy to the `evidence` bucket and
// records metadata through service-role-only database functions. An object is evidence
// only once an `evidence_files` row references it.
import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractEvidenceText, type ImageTextExtractor } from "@/lib/evidence/textExtraction";
import {
  EVIDENCE_BUCKET,
  QUARANTINE_BUCKET,
  type FinalizeUploadResult,
  type UploadGrant,
} from "@/lib/evidence/uploadTypes";
import { validateEvidenceFile, type EvidenceMimeType } from "./fileValidation";

export { EVIDENCE_BUCKET, QUARANTINE_BUCKET };
export const SIGNED_URL_TTL_SECONDS = 60;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface ValidatedManifest {
  fileIndex: number;
  declaredMime: EvidenceMimeType;
  originalFilename: string;
  claimedSize: number;
}

const GENERIC_RETRY = "Please try again.";

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

// ---------------------------------------------------------------------------------------
// Phase A — upload authorization (caller already verified the Analyst owns the report)
// ---------------------------------------------------------------------------------------
export async function authorizeEvidenceUploads(
  admin: SupabaseClient,
  reportId: string,
  analystId: string,
  manifests: ValidatedManifest[],
): Promise<{ grants: UploadGrant[]; errors: string[] }> {
  const grants: UploadGrant[] = [];
  const errors: string[] = [];

  // Free capacity held by abandoned uploads on this report before counting.
  const expired = await admin.rpc("expire_evidence_uploads", { p_report_id: reportId, p_limit: 50 });
  if (expired.error) console.error("lazy reservation expiry failed", { reportId, error: expired.error.message });

  for (const manifest of manifests) {
    const name = manifest.originalFilename;
    const reserved = await admin.rpc("reserve_evidence_upload", {
      p_report_id: reportId,
      p_analyst_id: analystId,
      p_original_filename: name,
      p_declared_mime: manifest.declaredMime,
      p_claimed_size: manifest.claimedSize,
    });
    if (reserved.error || !reserved.data) {
      const message = errorText(reserved.error);
      if (!/evidence_upload_capacity/.test(message)) {
        console.error("evidence upload reservation failed", { reportId, error: message });
      }
      errors.push(
        /evidence_upload_capacity/.test(message)
          ? `${name}: this report already has the maximum of 10 evidence files (including uploads in progress).`
          : /evidence_upload_forbidden/.test(message)
            ? `${name}: only the report author can add evidence.`
            : `${name}: the upload could not be authorized. ${GENERIC_RETRY}`,
      );
      continue;
    }

    const reservation = reserved.data as { reservation_id: string; upload_path: string; declared_mime: string };
    // upsert defaults to false: the token can create this one object but never overwrite it.
    const signed = await admin.storage.from(QUARANTINE_BUCKET).createSignedUploadUrl(reservation.upload_path);
    if (signed.error || !signed.data?.token) {
      console.error("signed upload URL creation failed", { reportId, error: signed.error?.message });
      await admin.rpc("cancel_evidence_upload", {
        p_reservation_id: reservation.reservation_id,
        p_analyst_id: analystId,
      });
      errors.push(`${name}: the upload could not be authorized. ${GENERIC_RETRY}`);
      continue;
    }

    grants.push({
      fileIndex: manifest.fileIndex,
      uploadId: reservation.reservation_id,
      path: reservation.upload_path,
      token: signed.data.token,
      declaredMime: reservation.declared_mime,
    });
  }

  return { grants, errors };
}

export async function cancelEvidenceUpload(
  admin: SupabaseClient,
  uploadId: string,
  analystId: string,
): Promise<void> {
  const { error } = await admin.rpc("cancel_evidence_upload", { p_reservation_id: uploadId, p_analyst_id: analystId });
  if (error) console.error("evidence upload cancel failed", { error: error.message });
}

// ---------------------------------------------------------------------------------------
// Phase B — finalization on the actual uploaded bytes
// ---------------------------------------------------------------------------------------
interface ClaimedUpload {
  outcome: "claimed";
  lease_id: string;
  report_id: string;
  upload_path: string;
  original_filename: string;
  declared_mime: EvidenceMimeType;
  claimed_size: number;
}

type ClaimResponse =
  | ClaimedUpload
  | { outcome: "finalized"; evidence_file_id: string }
  | { outcome: "in_progress" | "rejected" | "expired" | "not_found" };

async function removeQuietly(admin: SupabaseClient, bucket: string, path: string): Promise<void> {
  const { error } = await admin.storage.from(bucket).remove([path]);
  // Cleanup job retries anything left behind; never surface the path to the Analyst.
  if (error) console.error("evidence object cleanup deferred to cron", { bucket, error: error.message });
}

export async function finalizeEvidenceUpload(
  admin: SupabaseClient,
  uploadId: string,
  analystId: string,
  options: { imageExtractor?: ImageTextExtractor } = {},
): Promise<FinalizeUploadResult> {
  const claim = await admin.rpc("claim_evidence_upload", { p_reservation_id: uploadId, p_analyst_id: analystId });
  if (claim.error || !claim.data) {
    console.error("evidence upload claim failed", { error: claim.error?.message });
    return { ok: false, retryable: true, error: `The file could not be verified. ${GENERIC_RETRY}` };
  }

  const claimed = claim.data as ClaimResponse;
  switch (claimed.outcome) {
    case "finalized":
      return { ok: true, evidenceFileId: claimed.evidence_file_id }; // idempotent re-call
    case "in_progress":
      return { ok: false, retryable: true, error: "The file is still being verified." };
    case "rejected":
      return { ok: false, retryable: false, error: "This upload was rejected. Add the file again." };
    case "expired":
      return { ok: false, retryable: false, error: "This upload authorization expired. Add the file again." };
    case "not_found":
      return { ok: false, retryable: false, error: "Upload not found." };
  }

  const { lease_id: leaseId, upload_path: path, original_filename: name } = claimed;

  // Terminal failure: reject under our lease, then delete objects ONLY if the reservation
  // did not end up finalized (a committed finalize whose response was lost must never
  // have its evidence deleted). `verified` is passed once the bytes were validated, so a
  // lost-response finalize still runs text extraction.
  async function fail(
    reason: string,
    message: string,
    verified?: { bytes: Uint8Array; mimeType: EvidenceMimeType },
  ): Promise<FinalizeUploadResult> {
    const rejected = await admin.rpc("reject_evidence_upload", {
      p_reservation_id: uploadId,
      p_lease_id: leaseId,
      p_reason: reason,
    });
    if (rejected.error || !rejected.data) {
      console.error("evidence upload reject failed; objects left for cron", { error: rejected.error?.message });
      return { ok: false, retryable: false, error: message };
    }
    const status = rejected.data as { status: string; evidence_file_id?: string };
    if (status.status === "finalized" && status.evidence_file_id) {
      await removeQuietly(admin, QUARANTINE_BUCKET, path);
      if (verified) {
        await recordTextExtraction(admin, status.evidence_file_id, verified.bytes, verified.mimeType, options);
      }
      return { ok: true, evidenceFileId: status.evidence_file_id };
    }
    await removeQuietly(admin, QUARANTINE_BUCKET, path);
    await removeQuietly(admin, EVIDENCE_BUCKET, path);
    return { ok: false, retryable: false, error: message };
  }

  // Not uploaded yet (or transient Storage error): hand the reservation back for a retry.
  async function release(message: string): Promise<FinalizeUploadResult> {
    const released = await admin.rpc("release_evidence_upload", { p_reservation_id: uploadId, p_lease_id: leaseId });
    const status = (released.data as { status?: string } | null)?.status;
    if (status === "expired") {
      return { ok: false, retryable: false, error: "This upload authorization expired. Add the file again." };
    }
    return { ok: false, retryable: true, error: message };
  }

  // Download the actual bytes from quarantine (bounded by the bucket's 10 MB limit).
  const download = await admin.storage.from(QUARANTINE_BUCKET).download(path);
  if (download.error || !download.data) {
    return release(`${name}: the file has not finished uploading.`);
  }
  const bytes = new Uint8Array(await download.data.arrayBuffer());

  if (bytes.length !== claimed.claimed_size) {
    return fail("size_mismatch", `${name}: the uploaded file does not match its declared size.`);
  }

  const validation = validateEvidenceFile({ name, declaredType: claimed.declared_mime, bytes });
  if (!validation.ok) {
    return fail("invalid_content", validation.error);
  }
  if (validation.mimeType !== claimed.declared_mime) {
    return fail("content_mismatch", `${name}: the file contents do not match its declared type.`);
  }

  const contentHash = sha256Hex(bytes);

  // Write the verified bytes to the evidence bucket with the DETECTED content type.
  const copy = await admin.storage.from(EVIDENCE_BUCKET).upload(path, bytes, {
    contentType: validation.mimeType,
    upsert: false,
  });
  if (copy.error) {
    console.error("verified evidence copy failed", { error: copy.error.message });
    return fail("storage_failure", `${name}: the file could not be stored. ${GENERIC_RETRY}`);
  }

  const finalized = await admin.rpc("finalize_evidence_upload", {
    p_reservation_id: uploadId,
    p_lease_id: leaseId,
    p_content_hash: contentHash,
    p_size_bytes: bytes.length,
    p_mime_type: validation.mimeType,
  });
  const verified = { bytes, mimeType: validation.mimeType };
  if (finalized.error || !finalized.data) {
    const message = errorText(finalized.error);
    if (/evidence_file_limit/.test(message)) {
      return fail("evidence_file_limit", `${name}: this report already has the maximum of 10 evidence files.`, verified);
    }
    console.error("evidence finalize failed", { error: message });
    return fail("finalize_failed", `${name}: the file could not be recorded. ${GENERIC_RETRY}`, verified);
  }

  const evidenceFileId = (finalized.data as { evidence_file_id: string }).evidence_file_id;
  await removeQuietly(admin, QUARANTINE_BUCKET, path);
  await recordTextExtraction(admin, evidenceFileId, bytes, validation.mimeType, options);

  return { ok: true, evidenceFileId };
}

// ---------------------------------------------------------------------------------------
// Text extraction status — idempotent and recoverable
// ---------------------------------------------------------------------------------------
/** Text-extraction routes that Task 4 can complete without an AI provider. */
export const RECOVERABLE_EXTRACTION_PATHS = ["direct_text", "pdf_text_layer"] as const;

/** Upper bound for stored derived text (matches evidence_files_extracted_text_max). */
export const MAX_EXTRACTED_TEXT_CHARS = 50_000;

export type ExtractionStatus = "pending" | "succeeded" | "failed";

/**
 * Runs the (unchanged) extraction pipeline and records the outcome — status, error and the
 * derived text (Task 5: reused by indicator extraction and its retries) — on the evidence
 * row. Idempotent: only a row whose status is still in `allowFrom` (default: 'pending') is
 * updated, so repeated or concurrent runs (finalization, lost-response recovery, cron,
 * Analyst retry) cannot flip a recorded result. Only mutable extraction columns change;
 * provenance columns never do. Images stay 'pending' without an image extractor.
 */
export async function recordTextExtraction(
  admin: SupabaseClient,
  evidenceFileId: string,
  bytes: Uint8Array,
  mimeType: string,
  options: { imageExtractor?: ImageTextExtractor } = {},
  allowFrom: ExtractionStatus[] = ["pending"],
): Promise<"succeeded" | "failed" | "pending" | "error"> {
  const extraction = await extractEvidenceText({ bytes, mimeType }, options);
  if (extraction.status === "pending") return "pending";
  const update = admin
    .from("evidence_files")
    .update({
      extraction_status: extraction.status,
      extraction_error: extraction.status === "failed" ? extraction.error : null,
      extracted_text: extraction.status === "succeeded" ? extraction.text.slice(0, MAX_EXTRACTED_TEXT_CHARS) : null,
    })
    .eq("id", evidenceFileId);
  const { error } = await (allowFrom.length === 1
    ? update.eq("extraction_status", allowFrom[0])
    : update.in("extraction_status", allowFrom));
  if (error) {
    console.error("evidence extraction status update failed", { error: error.message });
    return "error";
  }
  return extraction.status;
}

export interface PendingExtractionRow {
  id: string;
  storage_path: string;
  mime_type: string | null;
  content_hash: string;
}

const MISSING_OBJECT = /not.?found|no such|does not exist/i;

/**
 * Re-runs text extraction for an ACCEPTED evidence file still in 'pending' (e.g. the
 * worker died after the finalize commit). Reads the verified copy from the `evidence`
 * bucket and checks it against the recorded content_hash before extracting; a mismatch or
 * a missing object is recorded as a failure instead of extracting unverified bytes.
 * Transient download errors leave the row pending for the next attempt.
 */
export async function recoverTextExtraction(
  admin: SupabaseClient,
  row: PendingExtractionRow,
  options: { imageExtractor?: ImageTextExtractor } = {},
  allowFrom: ExtractionStatus[] = ["pending"],
): Promise<"succeeded" | "failed" | "pending" | "error"> {
  const markFailed = async (message: string) => {
    const update = admin
      .from("evidence_files")
      .update({ extraction_status: "failed", extraction_error: message, extracted_text: null })
      .eq("id", row.id);
    const { error } = await (allowFrom.length === 1
      ? update.eq("extraction_status", allowFrom[0])
      : update.in("extraction_status", allowFrom));
    return error ? "error" : "failed";
  };

  const download = await admin.storage.from(EVIDENCE_BUCKET).download(row.storage_path);
  if (download.error || !download.data) {
    if (download.error && MISSING_OBJECT.test(download.error.message)) {
      return markFailed("The stored evidence file is missing.");
    }
    return "error"; // transient: retried later
  }
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  if (sha256Hex(bytes) !== row.content_hash) {
    console.error("evidence integrity mismatch during extraction recovery", { evidenceFileId: row.id });
    return markFailed("The stored evidence file does not match its recorded hash.");
  }
  return recordTextExtraction(admin, row.id, bytes, row.mime_type ?? "", options, allowFrom);
}

/** Finds accepted evidence whose text extraction never completed (bounded batch). */
export async function listPendingTextExtractions(
  admin: SupabaseClient,
  options: { limit: number; olderThan: Date },
): Promise<PendingExtractionRow[]> {
  const { data, error } = await admin
    .from("evidence_files")
    .select("id, storage_path, mime_type, content_hash")
    .eq("extraction_status", "pending")
    .in("extraction_path", [...RECOVERABLE_EXTRACTION_PATHS])
    .lt("uploaded_at", options.olderThan.toISOString())
    .order("uploaded_at", { ascending: true })
    .limit(options.limit);
  if (error) {
    console.error("pending extraction listing failed", { error: error.message });
    return [];
  }
  return (data ?? []) as PendingExtractionRow[];
}

// ---------------------------------------------------------------------------------------
// Evidence inspection — 60-second signed download URL for an ACCEPTED evidence path
// ---------------------------------------------------------------------------------------
export async function createEvidenceSignedUrl(
  admin: SupabaseClient,
  storagePath: string,
): Promise<{ ok: true; url: string; expiresInSeconds: number } | { ok: false; error: string }> {
  const { data, error } = await admin.storage
    .from(EVIDENCE_BUCKET)
    .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    console.error("signed URL creation failed", { error: error?.message });
    return { ok: false, error: "The evidence file could not be opened. Please try again." };
  }
  return { ok: true, url: data.signedUrl, expiresInSeconds: SIGNED_URL_TTL_SECONDS };
}

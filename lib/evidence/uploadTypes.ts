// Shared (browser + server) constants and types for the direct-to-Storage evidence upload
// lifecycle (design.md: "Evidence Upload Lifecycle"). No secrets or server-only code here.

/** Private quarantine bucket: browsers upload here via signed upload tokens only. */
export const QUARANTINE_BUCKET = "evidence-uploads";
/** Private bucket for accepted (verified) evidence; written by the server only. */
export const EVIDENCE_BUCKET = "evidence";

/** File claims sent by the browser before upload. Never trusted; re-verified on the bytes. */
export interface EvidenceManifest {
  name: string;
  type: string;
  size: number;
}

/** Per-file authorization returned to the report owner's browser. */
export interface UploadGrant {
  /** Index of the file in the submitted manifest list. */
  fileIndex: number;
  /** Reservation id; the only identifier the browser sends back at finalization. */
  uploadId: string;
  /** Server-generated object path in the quarantine bucket. */
  path: string;
  /** Signed upload token (bearer credential for this one path; keep in memory only). */
  token: string;
  /** Normalized declared MIME type to send as the upload's content type. */
  declaredMime: string;
}

export type FinalizeUploadResult =
  | { ok: true; evidenceFileId: string }
  | { ok: false; retryable: boolean; error: string };

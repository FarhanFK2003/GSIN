// Browser-side evidence upload orchestration: direct upload to the private quarantine
// bucket with a signed upload token, then server finalization (which verifies the actual
// bytes). A successful browser upload is NOT proof of acceptance — only a successful
// finalization is. Bytes never pass through a Vercel Function.
import { cancelEvidenceUpload, finalizeEvidenceUpload } from "@/app/evidence/actions";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { QUARANTINE_BUCKET, type FinalizeUploadResult, type UploadGrant } from "./uploadTypes";

export type FileUploadStatus = "waiting" | "uploading" | "verifying" | "done" | "failed";

export interface FileUploadOutcome {
  fileIndex: number;
  ok: boolean;
  error?: string;
}

export interface UploadDeps {
  uploadToSignedUrl(grant: UploadGrant, file: File): Promise<{ error: string | null }>;
  finalize(uploadId: string): Promise<FinalizeUploadResult>;
  cancel(uploadId: string): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export function browserUploadDeps(): UploadDeps {
  return {
    async uploadToSignedUrl(grant, file) {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.storage
        .from(QUARANTINE_BUCKET)
        .uploadToSignedUrl(grant.path, grant.token, file, { contentType: grant.declaredMime, upsert: false });
      return { error: error ? error.message : null };
    },
    finalize: (uploadId) => finalizeEvidenceUpload(uploadId),
    cancel: (uploadId) => cancelEvidenceUpload(uploadId),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

const FINALIZE_ATTEMPTS = 4;

async function uploadOne(
  file: File,
  grant: UploadGrant,
  deps: UploadDeps,
  onStatus: (status: FileUploadStatus, error?: string) => void,
): Promise<FileUploadOutcome> {
  onStatus("uploading");
  let uploadError: string | null;
  try {
    ({ error: uploadError } = await deps.uploadToSignedUrl(grant, file));
  } catch {
    uploadError = "network";
  }
  if (uploadError) {
    await deps.cancel(grant.uploadId).catch(() => undefined); // free the reserved slot now
    const error = `${file.name}: the upload failed. Please try again.`;
    onStatus("failed", error);
    return { fileIndex: grant.fileIndex, ok: false, error };
  }

  onStatus("verifying");
  for (let attempt = 1; attempt <= FINALIZE_ATTEMPTS; attempt++) {
    let result: FinalizeUploadResult;
    try {
      result = await deps.finalize(grant.uploadId);
    } catch {
      result = { ok: false, retryable: true, error: `${file.name}: the file could not be verified. Please try again.` };
    }
    if (result.ok) {
      onStatus("done");
      return { fileIndex: grant.fileIndex, ok: true };
    }
    if (!result.retryable || attempt === FINALIZE_ATTEMPTS) {
      onStatus("failed", result.error);
      return { fileIndex: grant.fileIndex, ok: false, error: result.error };
    }
    await deps.sleep(1000 * attempt);
  }
  /* c8 ignore next */
  return { fileIndex: grant.fileIndex, ok: false, error: `${file.name}: the file could not be verified.` };
}

/** Uploads and finalizes every granted file (concurrency-limited). */
export async function uploadAndFinalize(
  files: File[],
  grants: UploadGrant[],
  options: {
    deps?: UploadDeps;
    concurrency?: number;
    onStatus?: (fileIndex: number, status: FileUploadStatus, error?: string) => void;
  } = {},
): Promise<FileUploadOutcome[]> {
  const deps = options.deps ?? browserUploadDeps();
  const queue = [...grants];
  const outcomes: FileUploadOutcome[] = [];

  async function worker() {
    for (let grant = queue.shift(); grant; grant = queue.shift()) {
      const file = files[grant.fileIndex];
      const current = grant;
      outcomes.push(
        file
          ? await uploadOne(file, current, deps, (s, e) => options.onStatus?.(current.fileIndex, s, e))
          : { fileIndex: current.fileIndex, ok: false, error: "File missing." },
      );
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 3) }, worker));
  return outcomes.sort((a, b) => a.fileIndex - b.fileIndex);
}

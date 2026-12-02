// Browser-side pre-check of selected evidence files (fast feedback only — the server
// re-validates the actual uploaded bytes at finalization). Reuses the shared validators.
import type { EvidenceManifest } from "./uploadTypes";
import { validateEvidenceFile, validateEvidenceManifest } from "@/lib/storage/fileValidation";

export function manifestOf(file: File): EvidenceManifest {
  return { name: file.name, type: file.type, size: file.size };
}

/** Returns one message per problem file (claims, then actual bytes). */
export async function precheckFiles(files: File[]): Promise<string[]> {
  const errors: string[] = [];
  for (const file of files) {
    const claims = validateEvidenceManifest(manifestOf(file));
    if (!claims.ok) {
      errors.push(claims.error);
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const content = validateEvidenceFile({ name: file.name, declaredType: claims.declaredMime, bytes });
    if (!content.ok) errors.push(content.error);
    else if (content.mimeType !== claims.declaredMime) {
      errors.push(`${claims.originalFilename}: the file contents do not match its declared type.`);
    }
  }
  return errors;
}

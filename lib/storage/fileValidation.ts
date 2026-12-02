// Evidence file validation (design: "File validation (before storage)", Req 15.4).
//
// The file's actual bytes decide its type (magic bytes / text heuristic). The browser's
// declared MIME type and the filename extension are untrusted hints: they must agree
// with the detected type, and the stored content type is always the detected one.

export const MAX_EVIDENCE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_EVIDENCE_FILES_PER_REPORT = 10;
const MAX_ORIGINAL_FILENAME_LENGTH = 255;

export const ALLOWED_EVIDENCE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
] as const;

export type EvidenceMimeType = (typeof ALLOWED_EVIDENCE_MIME_TYPES)[number];

export const EXTENSION_BY_MIME: Record<EvidenceMimeType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
};

/** File-picker hint only; never used for validation. */
export const EVIDENCE_ACCEPT_ATTRIBUTE =
  ".png,.jpg,.jpeg,.gif,.pdf,.txt,.csv,image/png,image/jpeg,image/gif,application/pdf,text/plain,text/csv";

const EXTENSIONS_BY_MIME: Record<EvidenceMimeType, readonly string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "application/pdf": ["pdf"],
  "text/plain": ["txt"],
  "text/csv": ["csv"],
};

// Browser/OS aliases for the declared type (e.g. Windows reports CSV as Excel).
const DECLARED_ALIASES: Record<string, EvidenceMimeType> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "application/csv": "text/csv",
  "text/comma-separated-values": "text/csv",
};
const CSV_EXCEL_ALIAS = "application/vnd.ms-excel";

export interface EvidenceFileInput {
  name: string;
  declaredType: string;
  bytes: Uint8Array;
}

export type EvidenceValidationResult =
  | {
      ok: true;
      mimeType: EvidenceMimeType;
      extension: string;
      originalFilename: string;
      sizeBytes: number;
    }
  | { ok: false; error: string };

type SniffedKind = "image/png" | "image/jpeg" | "image/gif" | "application/pdf" | "text" | null;

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, i) => bytes[offset + i] === value);
}

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** Plain-text heuristic: valid UTF-8, no NUL bytes, almost no other control characters. */
export function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let controls = 0;
  for (const byte of bytes) {
    if (byte === 0x00) return false;
    // Allow TAB, LF, VT, FF, CR; count the remaining C0 controls and DEL.
    if ((byte < 0x20 && ![0x09, 0x0a, 0x0b, 0x0c, 0x0d].includes(byte)) || byte === 0x7f) {
      controls++;
    }
  }
  if (controls / bytes.length > 0.01) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Detects the file type from its leading bytes. */
export function sniffEvidenceType(bytes: Uint8Array): SniffedKind {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("%PDF-"))) return "application/pdf";
  if (looksLikeText(bytes)) return "text";
  return null;
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

/** Original filename kept as display metadata only; never used in storage paths. */
export function sanitizeOriginalFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (cleaned || "unnamed").slice(0, MAX_ORIGINAL_FILENAME_LENGTH);
}

function normalizeDeclared(declaredType: string): string {
  const base = declaredType.split(";")[0].trim().toLowerCase();
  return DECLARED_ALIASES[base] ?? base;
}

function resolveTextType(declared: string, extension: string): EvidenceMimeType | null {
  if (declared === "text/plain" || declared === "text/csv") return declared;
  if (declared === CSV_EXCEL_ALIAS) return extension === "csv" ? "text/csv" : null;
  if (declared === "") {
    if (extension === "csv") return "text/csv";
    if (extension === "txt") return "text/plain";
  }
  return null;
}

export function validateEvidenceFile(input: EvidenceFileInput): EvidenceValidationResult {
  const originalFilename = sanitizeOriginalFilename(input.name);
  const sizeBytes = input.bytes.length;

  if (sizeBytes === 0) {
    return { ok: false, error: `${originalFilename}: the file is empty.` };
  }
  if (sizeBytes > MAX_EVIDENCE_FILE_BYTES) {
    return { ok: false, error: `${originalFilename}: files must be 10 MB or smaller.` };
  }

  const sniffed = sniffEvidenceType(input.bytes);
  if (sniffed === null) {
    return {
      ok: false,
      error: `${originalFilename}: unsupported file type. Allowed: PNG, JPEG, GIF, PDF, TXT, CSV.`,
    };
  }

  const declared = normalizeDeclared(input.declaredType);
  const extension = extensionOf(originalFilename);

  let mimeType: EvidenceMimeType | null;
  if (sniffed === "text") {
    mimeType = resolveTextType(declared, extension);
  } else {
    const declaredMatches = declared === sniffed;
    const unknownDeclaredButExtensionMatches =
      declared === "" && EXTENSIONS_BY_MIME[sniffed].includes(extension);
    mimeType = declaredMatches || unknownDeclaredButExtensionMatches ? sniffed : null;
  }

  if (mimeType === null) {
    return {
      ok: false,
      error: `${originalFilename}: the file contents do not match its declared type.`,
    };
  }

  return {
    ok: true,
    mimeType,
    extension: EXTENSION_BY_MIME[mimeType],
    originalFilename,
    sizeBytes,
  };
}

export type ManifestValidationResult =
  | { ok: true; declaredMime: EvidenceMimeType; originalFilename: string; claimedSize: number }
  | { ok: false; error: string };

/**
 * Validates the browser's claims about a file before an upload is authorized (name, declared
 * type, size). Claims only — the uploaded bytes are re-validated at finalization, and the
 * detected type must equal the declared type resolved here.
 */
export function validateEvidenceManifest(manifest: {
  name: string;
  type: string;
  size: number;
}): ManifestValidationResult {
  const originalFilename = sanitizeOriginalFilename(manifest.name);
  const size = manifest.size;

  if (!Number.isInteger(size) || size <= 0) {
    return { ok: false, error: `${originalFilename}: the file is empty.` };
  }
  if (size > MAX_EVIDENCE_FILE_BYTES) {
    return { ok: false, error: `${originalFilename}: files must be 10 MB or smaller.` };
  }

  const declared = normalizeDeclared(manifest.type);
  const extension = extensionOf(originalFilename);

  let mime: EvidenceMimeType | null = null;
  if ((ALLOWED_EVIDENCE_MIME_TYPES as readonly string[]).includes(declared)) {
    mime = declared as EvidenceMimeType;
  } else if (declared === CSV_EXCEL_ALIAS && extension === "csv") {
    mime = "text/csv";
  } else if (declared === "") {
    mime =
      (Object.keys(EXTENSIONS_BY_MIME) as EvidenceMimeType[]).find((m) =>
        EXTENSIONS_BY_MIME[m].includes(extension),
      ) ?? null;
  }

  if (mime === null) {
    return {
      ok: false,
      error: `${originalFilename}: unsupported file type. Allowed: PNG, JPEG, GIF, PDF, TXT, CSV.`,
    };
  }
  if (!EXTENSIONS_BY_MIME[mime].includes(extension)) {
    return { ok: false, error: `${originalFilename}: the file name does not match its type.` };
  }

  return { ok: true, declaredMime: mime, originalFilename, claimedSize: size };
}

/** Lightweight pre-check for the browser (size, count, extension). The server re-validates. */
export function precheckEvidenceSelection(
  files: readonly { name: string; size: number }[],
): string[] {
  const errors: string[] = [];
  if (files.length > MAX_EVIDENCE_FILES_PER_REPORT) {
    errors.push(`Attach at most ${MAX_EVIDENCE_FILES_PER_REPORT} files.`);
  }
  const allowedExtensions = new Set(Object.values(EXTENSIONS_BY_MIME).flat());
  for (const file of files) {
    const name = sanitizeOriginalFilename(file.name);
    if (file.size > MAX_EVIDENCE_FILE_BYTES) errors.push(`${name}: files must be 10 MB or smaller.`);
    else if (file.size === 0) errors.push(`${name}: the file is empty.`);
    else if (!allowedExtensions.has(extensionOf(name))) {
      errors.push(`${name}: unsupported file type. Allowed: PNG, JPEG, GIF, PDF, TXT, CSV.`);
    }
  }
  return errors;
}

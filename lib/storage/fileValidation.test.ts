import { describe, expect, it } from "vitest";
import {
  MAX_EVIDENCE_FILE_BYTES,
  precheckEvidenceSelection,
  sanitizeOriginalFilename,
  sniffEvidenceType,
  validateEvidenceFile,
  validateEvidenceManifest,
} from "./fileValidation";

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? Array.from(p, (c) => c.charCodeAt(0)) : p)));

export const SAMPLES = {
  png: bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13]),
  jpeg: bytes([0xff, 0xd8, 0xff, 0xe0], "JFIF"),
  gif: bytes("GIF89a", [1, 0, 1, 0]),
  pdf: bytes("%PDF-1.4\n%binary"),
  text: new TextEncoder().encode("Victim was contacted by NovaTrade Capital.\n"),
  csv: new TextEncoder().encode("date,amount\n2026-01-01,500\n"),
  exe: bytes("MZ", [0x90, 0x00, 0x03, 0x00]),
  zip: bytes("PK", [0x03, 0x04, 0x14, 0x00]),
  html: new TextEncoder().encode("<html><script>alert(1)</script></html>"),
};

describe("sniffEvidenceType (magic bytes)", () => {
  it.each([
    ["png", "image/png"],
    ["jpeg", "image/jpeg"],
    ["gif", "image/gif"],
    ["pdf", "application/pdf"],
    ["text", "text"],
  ] as const)("detects %s", (sample, expected) => {
    expect(sniffEvidenceType(SAMPLES[sample])).toBe(expected);
  });

  it("detects GIF87a too", () => {
    expect(sniffEvidenceType(bytes("GIF87a", [0]))).toBe("image/gif");
  });

  it.each([
    ["Windows executable", SAMPLES.exe],
    ["ZIP archive", SAMPLES.zip],
    ["text containing NUL", bytes("hello", [0], "world")],
    ["invalid UTF-8", bytes([0xc3, 0x28, 0x41, 0x42])],
    ["mostly control characters", bytes([1, 2, 3, 4, 5, 6, 7, 8, 65])],
  ])("rejects %s", (_label, sample) => {
    expect(sniffEvidenceType(sample)).toBeNull();
  });
});

describe("validateEvidenceFile", () => {
  it.each([
    ["shot.png", "image/png", SAMPLES.png, "image/png", "png"],
    ["photo.jpeg", "image/jpeg", SAMPLES.jpeg, "image/jpeg", "jpg"],
    ["photo.jpg", "image/jpg", SAMPLES.jpeg, "image/jpeg", "jpg"],
    ["anim.gif", "image/gif", SAMPLES.gif, "image/gif", "gif"],
    ["doc.pdf", "application/pdf", SAMPLES.pdf, "application/pdf", "pdf"],
    ["chat.txt", "text/plain", SAMPLES.text, "text/plain", "txt"],
    ["tx.csv", "text/csv", SAMPLES.csv, "text/csv", "csv"],
    ["tx.csv", "application/vnd.ms-excel", SAMPLES.csv, "text/csv", "csv"],
    ["tx.csv", "", SAMPLES.csv, "text/csv", "csv"],
    ["shot.png", "", SAMPLES.png, "image/png", "png"],
  ] as const)("accepts %s declared as %j", (name, declaredType, data, mimeType, extension) => {
    const result = validateEvidenceFile({ name, declaredType, bytes: data });
    expect(result).toMatchObject({ ok: true, mimeType, extension, originalFilename: name, sizeBytes: data.length });
  });

  it("uses the detected type, never the browser's claim", () => {
    // PNG bytes declared as PDF: rejected rather than stored as either type.
    expect(validateEvidenceFile({ name: "x.pdf", declaredType: "application/pdf", bytes: SAMPLES.png }).ok).toBe(false);
    // PDF bytes declared as plain text: rejected.
    expect(validateEvidenceFile({ name: "x.txt", declaredType: "text/plain", bytes: SAMPLES.pdf }).ok).toBe(false);
    // Text declared as an image: rejected.
    expect(validateEvidenceFile({ name: "x.png", declaredType: "image/png", bytes: SAMPLES.text }).ok).toBe(false);
  });

  it.each([
    ["renamed executable", "invoice.pdf", "application/pdf", SAMPLES.exe],
    ["zip archive", "evidence.zip", "application/zip", SAMPLES.zip],
    ["HTML declared as HTML", "page.html", "text/html", SAMPLES.html],
    ["Excel alias on a non-CSV name", "data.xls", "application/vnd.ms-excel", SAMPLES.csv],
    ["text with unknown type and extension", "notes.md", "", SAMPLES.text],
  ])("rejects %s", (_label, name, declaredType, data) => {
    const result = validateEvidenceFile({ name, declaredType, bytes: data });
    expect(result.ok).toBe(false);
  });

  it("enforces the 10 MB limit exactly", () => {
    const atLimit = new Uint8Array(MAX_EVIDENCE_FILE_BYTES).fill(0x61); // 'a' — valid text
    expect(validateEvidenceFile({ name: "big.txt", declaredType: "text/plain", bytes: atLimit }).ok).toBe(true);

    const overLimit = new Uint8Array(MAX_EVIDENCE_FILE_BYTES + 1).fill(0x61);
    const result = validateEvidenceFile({ name: "big.txt", declaredType: "text/plain", bytes: overLimit });
    expect(result).toEqual({ ok: false, error: "big.txt: files must be 10 MB or smaller." });
  });

  it("rejects empty files", () => {
    expect(validateEvidenceFile({ name: "e.txt", declaredType: "text/plain", bytes: new Uint8Array() })).toEqual({
      ok: false,
      error: "e.txt: the file is empty.",
    });
  });
});

describe("sanitizeOriginalFilename", () => {
  it("preserves the original name as display metadata", () => {
    expect(sanitizeOriginalFilename("Chat log — victim (1).txt")).toBe("Chat log — victim (1).txt");
  });

  it("drops path components, control characters, and caps length", () => {
    expect(sanitizeOriginalFilename("C:\\Users\\x\\..\\secret.txt")).toBe("secret.txt");
    expect(sanitizeOriginalFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeOriginalFilename("a\u0000b\nc.txt")).toBe("abc.txt");
    expect(sanitizeOriginalFilename("   ")).toBe("unnamed");
    expect(sanitizeOriginalFilename(`${"x".repeat(300)}.txt`)).toHaveLength(255);
  });
});

describe("precheckEvidenceSelection (browser hint only)", () => {
  it("flags too many files, oversized files and unsupported extensions", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, size: 10 }));
    expect(precheckEvidenceSelection(eleven)).toContain("Attach at most 10 files.");
    expect(precheckEvidenceSelection([{ name: "a.pdf", size: MAX_EVIDENCE_FILE_BYTES + 1 }])[0]).toMatch(/10 MB/);
    expect(precheckEvidenceSelection([{ name: "a.exe", size: 5 }])[0]).toMatch(/unsupported/);
    expect(precheckEvidenceSelection([{ name: "a.png", size: 5 }])).toEqual([]);
  });
});

describe("validateEvidenceManifest (browser claims, before upload)", () => {
  it.each([
    ["chat.txt", "text/plain", "text/plain"],
    ["tx.csv", "text/csv", "text/csv"],
    ["tx.csv", "application/vnd.ms-excel", "text/csv"],
    ["tx.csv", "", "text/csv"],
    ["photo.JPG", "image/jpeg", "image/jpeg"],
    ["photo.jpeg", "image/jpg", "image/jpeg"],
    ["doc.pdf", "application/pdf", "application/pdf"],
    ["shot.png", "", "image/png"],
  ])("accepts %s declared as %j → %s", (name, type, declaredMime) => {
    expect(validateEvidenceManifest({ name, type, size: 100 })).toEqual({
      ok: true,
      declaredMime,
      originalFilename: name,
      claimedSize: 100,
    });
  });

  it.each([
    ["empty", { name: "a.txt", type: "text/plain", size: 0 }, /empty/],
    ["fractional size", { name: "a.txt", type: "text/plain", size: 1.5 }, /empty/],
    ["over 10 MB", { name: "a.pdf", type: "application/pdf", size: MAX_EVIDENCE_FILE_BYTES + 1 }, /10 MB/],
    ["disallowed type", { name: "a.html", type: "text/html", size: 5 }, /unsupported/],
    ["unknown extension, no type", { name: "a.exe", type: "", size: 5 }, /unsupported/],
    ["extension contradicts type", { name: "a.pdf", type: "image/png", size: 5 }, /does not match its type/],
    ["Excel alias on non-CSV", { name: "a.xls", type: "application/vnd.ms-excel", size: 5 }, /unsupported/],
  ])("rejects %s", (_label, manifest, message) => {
    const result = validateEvidenceManifest(manifest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(message);
  });

  it("sanitizes the claimed filename (never used in storage paths)", () => {
    expect(validateEvidenceManifest({ name: "..\\..\\evil\u0000.txt", type: "text/plain", size: 1 })).toMatchObject({
      ok: true,
      originalFilename: "evil.txt",
    });
  });
});

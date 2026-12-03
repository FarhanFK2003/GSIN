import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { IMAGE_AWAITING_PROVIDER, extractEvidenceText, extractionPathFor, prepareImageForVlm } =
  await import("./textExtraction");

const encode = (s: string) => new TextEncoder().encode(s);

/** Builds a minimal, valid single-page PDF (correct xref offsets). */
function buildPdf(pageContent: string | null): Uint8Array {
  const stream = pageContent ?? "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encode(pdf);
}

/**
 * Builds a valid multi-page PDF sharing one non-embedded standard font (Helvetica).
 * Pages are US-Letter width: pdf.js drops glyphs positioned outside the page box.
 */
function buildMultiPagePdf(pageContents: string[]): Uint8Array {
  const n = pageContents.length;
  const pageIds = pageContents.map((_, i) => 4 + i * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${n} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pageContents.forEach((content, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 144] /Contents ${pageIds[i] + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encode(pdf);
}

describe("extractionPathFor", () => {
  it.each([
    ["text/plain", "direct_text"],
    ["text/csv", "direct_text"],
    ["application/pdf", "pdf_text_layer"],
    ["image/png", "vlm_image"],
    ["image/jpeg", "vlm_image"],
    ["image/gif", "vlm_image"],
  ])("%s → %s", (mime, path) => {
    expect(extractionPathFor(mime)).toBe(path);
  });

  it("refuses types outside the allowlist", () => {
    expect(() => extractionPathFor("text/html")).toThrow();
  });
});

describe("direct text extraction (TXT / CSV)", () => {
  it("decodes UTF-8 text and strips a BOM", async () => {
    const result = await extractEvidenceText({
      bytes: encode("﻿Call +1 555 0147 — NovaTrade"),
      mimeType: "text/plain",
    });
    expect(result).toEqual({ status: "succeeded", extractionPath: "direct_text", text: "Call +1 555 0147 — NovaTrade" });
  });

  it("returns CSV content verbatim", async () => {
    const csv = "date,wallet\n2026-01-02,bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh\n";
    const result = await extractEvidenceText({ bytes: encode(csv), mimeType: "text/csv" });
    expect(result).toMatchObject({ status: "succeeded", extractionPath: "direct_text", text: csv });
  });

  it("fails a whitespace-only file with a safe message", async () => {
    const result = await extractEvidenceText({ bytes: encode(" \n\t "), mimeType: "text/plain" });
    expect(result).toEqual({ status: "failed", extractionPath: "direct_text", error: "The file contains no text." });
  });
});

describe("PDF text-layer extraction (unpdf)", () => {
  it("extracts text from a PDF with a text layer", async () => {
    const pdf = buildPdf("BT /F1 18 Tf 20 100 Td (NovaTrade Capital LLC) Tj ET");
    const result = await extractEvidenceText({ bytes: pdf, mimeType: "application/pdf" });
    expect(result.status).toBe("succeeded");
    expect(result.status === "succeeded" && result.text).toContain("NovaTrade Capital LLC");
    expect(result.extractionPath).toBe("pdf_text_layer");
  });

  it("fails clearly when the PDF has no text layer (no OCR fallback)", async () => {
    const result = await extractEvidenceText({ bytes: buildPdf(null), mimeType: "application/pdf" });
    expect(result).toEqual({
      status: "failed",
      extractionPath: "pdf_text_layer",
      error: "The PDF has no extractable text layer (scanned or image-only PDFs are not supported).",
    });
  });

  it("fails safely on a corrupt PDF without throwing", async () => {
    const result = await extractEvidenceText({ bytes: encode("%PDF-1.4\ngarbage"), mimeType: "application/pdf" });
    expect(result).toEqual({ status: "failed", extractionPath: "pdf_text_layer", error: "The PDF could not be read." });
  });

  // pdfjs-dist is not installed, so unpdf skips its Node defaults (standard-font / CMap
  // URLs) — the code path behind the build warning. Text extraction must not depend on them.
  it("extracts every page of a multi-page PDF without pdf.js standard-font data", async () => {
    const pdf = buildMultiPagePdf([
      "BT /F1 14 Tf 20 100 Td (Page one: wallet bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh) Tj ET",
      "BT /F1 14 Tf 20 100 Td (Page two: support@novatrade-capital.example) Tj ET",
      "BT /F1 14 Tf 20 100 Td (Page three: +1 202 555 0147) Tj ET",
    ]);
    const result = await extractEvidenceText({ bytes: pdf, mimeType: "application/pdf" });
    expect(result.status).toBe("succeeded");
    const text = result.status === "succeeded" ? result.text : "";
    expect(text).toContain("bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh");
    expect(text).toContain("support@novatrade-capital.example");
    expect(text).toContain("+1 202 555 0147");
    expect(text.indexOf("Page one")).toBeLessThan(text.indexOf("Page two"));
    expect(text.indexOf("Page two")).toBeLessThan(text.indexOf("Page three"));
  });

  it("does not mutate or detach the caller's evidence bytes", async () => {
    const pdf = buildPdf("BT /F1 18 Tf 20 100 Td (NovaTrade Capital LLC) Tj ET");
    const before = pdf.slice();
    await extractEvidenceText({ bytes: pdf, mimeType: "application/pdf" });
    expect(pdf.byteLength).toBe(before.byteLength);
    expect(pdf).toEqual(before);
  });
});

describe("production bundling of unpdf", () => {
  // The tests above run unpdf unbundled under Node; the production server must load the
  // same module rather than a webpack-rewritten copy (see next.config.ts).
  it("next.config.ts keeps unpdf external to the server bundle", async () => {
    const { default: nextConfig } = await import("../../next.config");
    expect(nextConfig.serverExternalPackages).toContain("unpdf");
  });
});

describe("image preparation for the multimodal (VLM) provider", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it("prepares a base64 payload with the detected MIME type", () => {
    const prepared = prepareImageForVlm(png, "image/png");
    expect(prepared).toEqual({ base64: Buffer.from(png).toString("base64"), mimeType: "image/png" });
    expect(Buffer.from(prepared.base64, "base64")).toEqual(Buffer.from(png));
  });

  it("stays pending when no image extractor is configured (Task 5 supplies it)", async () => {
    const result = await extractEvidenceText({ bytes: png, mimeType: "image/png" });
    expect(result).toEqual({ status: "pending", extractionPath: "vlm_image", reason: IMAGE_AWAITING_PROVIDER });
  });

  it("routes the prepared image to a configured extractor", async () => {
    const extractTextFromImage = vi.fn(async () => "Telegram @NovaTradeCapital");
    const result = await extractEvidenceText({ bytes: png, mimeType: "image/png" }, { imageExtractor: { extractTextFromImage } });

    expect(extractTextFromImage).toHaveBeenCalledWith(prepareImageForVlm(png, "image/png"));
    expect(result).toEqual({ status: "succeeded", extractionPath: "vlm_image", text: "Telegram @NovaTradeCapital" });
  });

  it("records a failure (without the provider's raw error) when the extractor throws", async () => {
    const extractTextFromImage = vi.fn(async () => {
      throw new Error("401 invalid api key sk-xxx");
    });
    const result = await extractEvidenceText({ bytes: png, mimeType: "image/png" }, { imageExtractor: { extractTextFromImage } });
    expect(result).toEqual({ status: "failed", extractionPath: "vlm_image", error: "AI image transcription failed." });
  });
});

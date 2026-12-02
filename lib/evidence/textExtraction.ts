// Evidence text extraction pipeline (Task 4.3; design: "Evidence Processing Pipeline").
//
//   text/plain, text/csv          → direct_text     (UTF-8 decode)
//   application/pdf               → pdf_text_layer  (unpdf; text layer only, no OCR)
//   image/png, image/jpeg, image/gif → vlm_image    (base64 image handed to the
//                                     ExtractionProvider's vision capability — Task 5)
//
// Failures are reported per file and never throw, so one bad file cannot block the
// report. Error strings are fixed messages safe to store and show to Analysts.
import "server-only";
import { extractText, getDocumentProxy } from "unpdf";

export type ExtractionPath = "direct_text" | "pdf_text_layer" | "vlm_image";

/** The image capability of the design's ExtractionProvider (implemented in Task 5). */
export interface ImageTextExtractor {
  extractTextFromImage(file: { base64: string; mimeType: string }): Promise<string>;
}

export type EvidenceExtractionResult =
  | { status: "succeeded"; extractionPath: ExtractionPath; text: string }
  | { status: "failed"; extractionPath: ExtractionPath; error: string }
  | { status: "pending"; extractionPath: "vlm_image"; reason: string };

export const IMAGE_AWAITING_PROVIDER = "Awaiting AI image transcription (provider not configured).";

export function extractionPathFor(mimeType: string): ExtractionPath {
  if (mimeType === "text/plain" || mimeType === "text/csv") return "direct_text";
  if (mimeType === "application/pdf") return "pdf_text_layer";
  if (mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/gif") {
    return "vlm_image";
  }
  throw new Error(`No extraction path for MIME type ${mimeType}`);
}

/** Prepares an image for a multimodal model: base64 payload plus its detected MIME type. */
export function prepareImageForVlm(
  bytes: Uint8Array,
  mimeType: string,
): { base64: string; mimeType: string } {
  return { base64: Buffer.from(bytes).toString("base64"), mimeType };
}

function decodeText(bytes: Uint8Array): string {
  // Validation already guaranteed valid UTF-8; strip a leading BOM.
  return new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
}

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  // unpdf/pdf.js may detach the buffer it is given; pass a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  } finally {
    // Release the parsed document (pdf.js keeps it alive until its loading task is destroyed).
    await pdf.loadingTask.destroy();
  }
}

export async function extractEvidenceText(
  file: { bytes: Uint8Array; mimeType: string },
  options: { imageExtractor?: ImageTextExtractor } = {},
): Promise<EvidenceExtractionResult> {
  const extractionPath = extractionPathFor(file.mimeType);

  if (extractionPath === "direct_text") {
    const text = decodeText(file.bytes);
    return text.trim()
      ? { status: "succeeded", extractionPath, text }
      : { status: "failed", extractionPath, error: "The file contains no text." };
  }

  if (extractionPath === "pdf_text_layer") {
    try {
      const text = await extractPdfText(file.bytes);
      return text.trim()
        ? { status: "succeeded", extractionPath, text }
        : {
            status: "failed",
            extractionPath,
            error: "The PDF has no extractable text layer (scanned or image-only PDFs are not supported).",
          };
    } catch {
      return { status: "failed", extractionPath, error: "The PDF could not be read." };
    }
  }

  // vlm_image
  if (!options.imageExtractor) {
    return { status: "pending", extractionPath, reason: IMAGE_AWAITING_PROVIDER };
  }
  try {
    const text = await options.imageExtractor.extractTextFromImage(
      prepareImageForVlm(file.bytes, file.mimeType),
    );
    return text.trim()
      ? { status: "succeeded", extractionPath, text }
      : { status: "failed", extractionPath, error: "No text could be derived from the image." };
  } catch {
    return { status: "failed", extractionPath, error: "AI image transcription failed." };
  }
}

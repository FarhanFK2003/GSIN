// Extraction provider contracts (design.md "Extraction Provider Interface").

export const INDICATOR_TYPES = [
  "url",
  "phone_number",
  "social_media_account",
  "company_identity",
  "crypto_wallet_address",
] as const;

export type IndicatorType = (typeof INDICATOR_TYPES)[number];

export interface EvidenceText {
  evidenceFileId: string;
  fileName: string;
  textContent: string;
  extractionPath: "direct_text" | "pdf_text_layer" | "vlm_image";
}

export interface ExtractionRequest {
  reportId: string;
  reportText: string; // title + description
  evidenceTexts: EvidenceText[];
}

export interface IndicatorExtractionResult {
  indicatorType: IndicatorType;
  rawValue: string;
  confidence: number; // 0–1; < 0.5 → flagged for review
  evidenceFileId: string | null; // null = extracted from the report text itself
  extractionModelId: string; // value of EXTRACTION_MODEL
}

export type ProviderFailureKind = "configuration" | "timeout" | "http" | "invalid_response" | "network";

/** Provider calls never throw; failures are returned with a safe, descriptive message. */
export type ProviderOutcome<T> =
  | { success: true; data: T }
  | { success: false; kind: ProviderFailureKind; error: string };

export interface ExtractionProvider {
  readonly modelId: string;
  extractIndicators(request: ExtractionRequest): Promise<ProviderOutcome<IndicatorExtractionResult[]>>;
  /** Vision-language transcription of an image (not OCR). */
  extractTextFromImage(file: { base64: string; mimeType: string }): Promise<ProviderOutcome<string>>;
}

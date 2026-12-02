// Strict validation of AI extraction output before anything is persisted.
//
// The model may only cite sources it was given ("report" or "evidence_<n>"), may only
// return the five indicator types, must give a confidence in [0, 1], and every value must
// literally appear in the cited source text ("grounding") — otherwise it is dropped. Source
// text is untrusted (it can contain prompt-injection attempts); grounding plus the strict
// schema bound what an injected instruction can cause. Confidence is the model's
// transcription/classification confidence only — never evidence of fraud.
import { z } from "zod";
import { INDICATOR_TYPES, type ExtractionRequest, type IndicatorExtractionResult } from "./types";

export const MAX_INDICATORS_PER_RESPONSE = 200;
export const MAX_INDICATOR_VALUE_LENGTH = 2048;
export const MAX_SOURCE_CHARS = 20_000;

export interface ExtractionSource {
  id: string; // "report" | "evidence_<n>"
  evidenceFileId: string | null;
  label: string;
  text: string;
}

/** Sources sent to the model; per-source text is capped to bound prompt size. */
export function buildSources(request: ExtractionRequest): ExtractionSource[] {
  return [
    { id: "report", evidenceFileId: null, label: "Report text", text: request.reportText.slice(0, MAX_SOURCE_CHARS) },
    ...request.evidenceTexts.map((evidence, index) => ({
      id: `evidence_${index + 1}`,
      evidenceFileId: evidence.evidenceFileId,
      label: evidence.fileName,
      text: evidence.textContent.slice(0, MAX_SOURCE_CHARS),
    })),
  ];
}

/** JSON Schema for the provider's structured output (strict mode). */
export function responseJsonSchema(sourceIds: string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["indicators"],
    properties: {
      indicators: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "value", "confidence", "source"],
          properties: {
            type: { type: "string", enum: [...INDICATOR_TYPES] },
            value: { type: "string" },
            confidence: { type: "number" },
            source: { type: "string", enum: sourceIds },
          },
        },
      },
    },
  } as const;
}

const aiIndicatorSchema = z
  .object({
    type: z.enum(INDICATOR_TYPES),
    value: z.string(),
    confidence: z.number().finite().min(0).max(1),
    source: z.string(),
  })
  .strict();

const aiResponseSchema = z
  .object({ indicators: z.array(aiIndicatorSchema).max(MAX_INDICATORS_PER_RESPONSE) })
  .strict();

const compact = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** True when the value (or its handle/URL-scheme-less form) appears in the source text. */
export function isGrounded(value: string, sourceText: string): boolean {
  const haystack = compact(sourceText);
  const candidates = new Set([
    compact(value),
    compact(value.replace(/^@/, "")),
    compact(value.replace(/^https?:\/\//i, "")),
    compact(value.replace(/^https?:\/\/(www\.)?/i, "")),
  ]);
  for (const candidate of candidates) {
    if (candidate.length > 0 && haystack.includes(candidate)) return true;
  }
  return false;
}

export type ValidationOutcome =
  | { ok: true; indicators: IndicatorExtractionResult[]; dropped: number }
  | { ok: false; error: string };

/** Parses and validates a provider response; never throws. */
export function validateExtractionResponse(
  raw: unknown,
  sources: ExtractionSource[],
  modelId: string,
): ValidationOutcome {
  const parsed = aiResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "The AI response did not match the required indicator schema." };
  }

  const byId = new Map(sources.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const indicators: IndicatorExtractionResult[] = [];
  let dropped = 0;

  for (const item of parsed.data.indicators) {
    const source = byId.get(item.source);
    const value = item.value.trim();
    const valid =
      source !== undefined &&
      value.length > 0 &&
      value.length <= MAX_INDICATOR_VALUE_LENGTH &&
      !/[\u0000-\u001f\u007f]/.test(value) &&
      isGrounded(value, source.text);
    if (!valid) {
      dropped++;
      continue;
    }
    const key = `${source.id}|${item.type}|${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    indicators.push({
      indicatorType: item.type,
      rawValue: value,
      confidence: item.confidence,
      evidenceFileId: source.evidenceFileId,
      extractionModelId: modelId,
    });
  }

  return { ok: true, indicators, dropped };
}

// Selects the extraction provider from EXTRACTION_PROVIDER (Task 5.1). Switching providers
// requires changes only here. Configuration problems are returned as descriptive errors —
// the application and manual indicator entry keep working without AI configuration.
import "server-only";
import type { ImageTextExtractor } from "@/lib/evidence/textExtraction";
import { readExtractionConfig } from "./config";
import { OpenAIExtractionProvider } from "./openaiProvider";
import type { ExtractionProvider } from "./types";

export type ProviderResult = { ok: true; provider: ExtractionProvider } | { ok: false; error: string };

export function getExtractionProvider(options: { timeoutMs?: number } = {}): ProviderResult {
  const config = readExtractionConfig();
  if (!config.ok) return { ok: false, error: config.error };
  switch (config.config.provider) {
    case "openai":
      return {
        ok: true,
        provider: new OpenAIExtractionProvider({ config: config.config, timeoutMs: options.timeoutMs }),
      };
  }
}

/** Adapts the provider's vision capability to Task 4's image-extraction interface. */
export function toImageTextExtractor(provider: ExtractionProvider): ImageTextExtractor {
  return {
    async extractTextFromImage(file) {
      const outcome = await provider.extractTextFromImage(file);
      if (!outcome.success) throw new Error(outcome.error);
      return outcome.data;
    },
  };
}

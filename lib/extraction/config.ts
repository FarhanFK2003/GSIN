// AI extraction configuration, read lazily from the environment at initialization and on
// every invocation (never at app startup). No model default exists in code: a missing
// EXTRACTION_MODEL is a configuration error, never a silent fallback.
import "server-only";

export interface ExtractionConfig {
  provider: "openai";
  model: string;
  apiKey: string;
  baseUrl: string;
}

/** The provider's own public endpoint (not a model choice); overridable via AI_API_BASE_URL. */
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export type ConfigResult = { ok: true; config: ExtractionConfig } | { ok: false; error: string };

export function readExtractionConfig(env: NodeJS.ProcessEnv = process.env): ConfigResult {
  const provider = env.EXTRACTION_PROVIDER?.trim();
  if (!provider) {
    return { ok: false, error: "EXTRACTION_PROVIDER is not configured — set it to enable AI extraction." };
  }
  if (provider !== "openai") {
    return {
      ok: false,
      // The value itself is never echoed: this message is stored on the report and shown to
      // Analysts, and a misplaced secret must not leak through it (Task 16).
      error: "EXTRACTION_PROVIDER is set to an unsupported value — supported providers: openai.",
    };
  }

  const model = env.EXTRACTION_MODEL?.trim();
  if (!model) {
    return { ok: false, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." };
  }
  const apiKey = env.AI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, error: "AI_API_KEY is not configured — set it to enable AI extraction." };
  }

  const rawBase = env.AI_API_BASE_URL?.trim() || OPENAI_DEFAULT_BASE_URL;
  let base: URL;
  try {
    base = new URL(rawBase);
  } catch {
    return { ok: false, error: "AI_API_BASE_URL is not a valid URL." };
  }
  const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
  if (base.protocol !== "https:" && !(local && base.protocol === "http:")) {
    return { ok: false, error: "AI_API_BASE_URL must use https." };
  }

  return {
    ok: true,
    config: { provider: "openai", model, apiKey, baseUrl: base.toString().replace(/\/+$/, "") },
  };
}

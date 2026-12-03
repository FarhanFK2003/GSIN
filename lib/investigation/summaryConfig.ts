// Investigation summary configuration (Task 14.1). Read lazily — when the provider is
// created and again on every call — never at startup. No model default exists in code: a
// missing SUMMARY_MODEL is a configuration error, never a silent fallback. Shares the
// server-only AI_API_KEY / AI_API_BASE_URL with extraction.
import "server-only";

export interface SummaryConfig {
  provider: "openai";
  model: string;
  apiKey: string;
  baseUrl: string;
}

const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export type SummaryConfigResult = { ok: true; config: SummaryConfig } | { ok: false; error: string };

export function readSummaryConfig(env: NodeJS.ProcessEnv = process.env): SummaryConfigResult {
  const provider = env.SUMMARY_PROVIDER?.trim();
  if (!provider) return { ok: false, error: "SUMMARY_PROVIDER is not configured — set it to enable report generation." };
  if (provider !== "openai") {
    // The value itself is never echoed (it reaches the Analyst UI); see lib/extraction/config.ts.
    return { ok: false, error: "SUMMARY_PROVIDER is set to an unsupported value — supported providers: openai." };
  }
  const model = env.SUMMARY_MODEL?.trim();
  if (!model) return { ok: false, error: "SUMMARY_MODEL is not configured — set it to enable report generation." };
  const apiKey = env.AI_API_KEY?.trim();
  if (!apiKey) return { ok: false, error: "AI_API_KEY is not configured — set it to enable report generation." };

  let base: URL;
  try {
    base = new URL(env.AI_API_BASE_URL?.trim() || OPENAI_DEFAULT_BASE_URL);
  } catch {
    return { ok: false, error: "AI_API_BASE_URL is not a valid URL." };
  }
  const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
  if (base.protocol !== "https:" && !(local && base.protocol === "http:")) {
    return { ok: false, error: "AI_API_BASE_URL must use https." };
  }
  return { ok: true, config: { provider: "openai", model, apiKey, baseUrl: base.toString().replace(/\/+$/, "") } };
}

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { readExtractionConfig } = await import("./config");
const { getExtractionProvider, toImageTextExtractor } = await import("./providerFactory");

const full = {
  EXTRACTION_PROVIDER: "openai",
  EXTRACTION_MODEL: "configured-model-id",
  AI_API_KEY: "sk-test-key",
} as unknown as NodeJS.ProcessEnv;

afterEach(() => vi.unstubAllEnvs());

describe("readExtractionConfig (lazy, no fallbacks)", () => {
  it("reads provider, model, key and the provider's default endpoint", () => {
    expect(readExtractionConfig(full)).toEqual({
      ok: true,
      config: { provider: "openai", model: "configured-model-id", apiKey: "sk-test-key", baseUrl: "https://api.openai.com/v1" },
    });
  });

  it.each([
    ["EXTRACTION_PROVIDER", { ...full, EXTRACTION_PROVIDER: "" }, "EXTRACTION_PROVIDER is not configured — set it to enable AI extraction."],
    ["EXTRACTION_MODEL", { ...full, EXTRACTION_MODEL: " " }, "EXTRACTION_MODEL is not configured — set it to enable AI extraction."],
    ["AI_API_KEY", { ...full, AI_API_KEY: undefined }, "AI_API_KEY is not configured — set it to enable AI extraction."],
  ])("returns a descriptive error when %s is missing (never a default model)", (_name, env, error) => {
    expect(readExtractionConfig(env as NodeJS.ProcessEnv)).toEqual({ ok: false, error });
  });

  it("rejects unsupported providers and insecure endpoints", () => {
    expect(readExtractionConfig({ ...full, EXTRACTION_PROVIDER: "anthropic" })).toMatchObject({ ok: false, error: expect.stringMatching(/unsupported value/) });
    expect(readExtractionConfig({ ...full, AI_API_BASE_URL: "http://proxy.example/v1" })).toEqual({ ok: false, error: "AI_API_BASE_URL must use https." });
    expect(readExtractionConfig({ ...full, AI_API_BASE_URL: "not a url" })).toEqual({ ok: false, error: "AI_API_BASE_URL is not a valid URL." });
  });

  it("accepts a custom https endpoint and local http for development", () => {
    expect(readExtractionConfig({ ...full, AI_API_BASE_URL: "https://gateway.example/v1/" })).toMatchObject({ config: { baseUrl: "https://gateway.example/v1" } });
    expect(readExtractionConfig({ ...full, AI_API_BASE_URL: "http://localhost:8080/v1" })).toMatchObject({ ok: true });
  });

  it("never includes the API key in error messages", () => {
    const result = readExtractionConfig({ ...full, AI_API_BASE_URL: "ftp://x" });
    expect(JSON.stringify(result)).not.toContain("sk-test-key");
  });
});

describe("getExtractionProvider", () => {
  it("returns the configuration error without throwing (app keeps working)", () => {
    vi.stubEnv("EXTRACTION_PROVIDER", "openai");
    vi.stubEnv("EXTRACTION_MODEL", "");
    vi.stubEnv("AI_API_KEY", "k");
    expect(getExtractionProvider()).toEqual({ ok: false, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." });
  });

  it("builds the OpenAI provider with the configured model id", () => {
    vi.stubEnv("EXTRACTION_PROVIDER", "openai");
    vi.stubEnv("EXTRACTION_MODEL", "configured-model-id");
    vi.stubEnv("AI_API_KEY", "k");
    const result = getExtractionProvider();
    expect(result.ok && result.provider.modelId).toBe("configured-model-id");
  });

  it("adapts provider failures to the Task 4 image extractor contract (throws)", async () => {
    const extractor = toImageTextExtractor({
      modelId: "m",
      extractIndicators: vi.fn(),
      extractTextFromImage: vi.fn(async () => ({ success: false as const, kind: "timeout" as const, error: "late" })),
    });
    await expect(extractor.extractTextFromImage({ base64: "", mimeType: "image/png" })).rejects.toThrow("late");
  });
});

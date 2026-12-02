import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { OpenAIExtractionProvider } = await import("./openaiProvider");
import type { ConfigResult, ExtractionConfig } from "./config";

const config: ExtractionConfig = {
  provider: "openai",
  model: "configured-model-id",
  apiKey: "sk-secret-test-key",
  baseUrl: "https://api.example/v1",
};
const request = {
  reportId: "r",
  reportText: "NovaTrade Capital\n\ncall +1 555 0147",
  evidenceTexts: [{ evidenceFileId: "ev-1", fileName: "chat.txt", textContent: "telegram @NovaTradeCapital", extractionPath: "direct_text" as const }],
};

function respond(body: unknown, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const completion = (content: unknown) => ({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] });

function provider(fetchImpl: typeof fetch, readConfig: () => ConfigResult = () => ({ ok: true, config })) {
  return new OpenAIExtractionProvider({ config, fetchImpl, readConfig, timeoutMs: 50 });
}

describe("OpenAIExtractionProvider.extractIndicators", () => {
  it("sends a strict structured-output request with the configured model and returns validated indicators", async () => {
    const fetchImpl = vi.fn(async () =>
      respond(completion({ indicators: [{ type: "social_media_account", value: "@NovaTradeCapital", confidence: 0.8, source: "evidence_1" }] })),
    );
    const result = await provider(fetchImpl as unknown as typeof fetch).extractIndicators(request);

    expect(result).toEqual({
      success: true,
      data: [{ indicatorType: "social_media_account", rawValue: "@NovaTradeCapital", confidence: 0.8, evidenceFileId: "ev-1", extractionModelId: "configured-model-id" }],
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-secret-test-key");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("configured-model-id");
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.properties.indicators.items.properties.source.enum).toEqual(["report", "evidence_1"]);
    expect(body.messages[0].content).toMatch(/untrusted data/);
    expect(JSON.parse(body.messages[1].content).sources).toHaveLength(2);
  });

  it("re-checks configuration on every invocation and never calls the API without it", async () => {
    const fetchImpl = vi.fn();
    const p = provider(fetchImpl as unknown as typeof fetch, () => ({ ok: false, error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction." }));
    expect(await p.extractIndicators(request)).toEqual({
      success: false,
      kind: "configuration",
      error: "EXTRACTION_MODEL is not configured — set it to enable AI extraction.",
    });
    expect(await p.extractTextFromImage({ base64: "AA==", mimeType: "image/png" })).toMatchObject({ success: false, kind: "configuration" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("times out instead of hanging", async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const result = await provider(fetchImpl as unknown as typeof fetch).extractIndicators(request);
    expect(result).toEqual({ success: false, kind: "timeout", error: "The AI provider did not respond in time." });
  });

  it.each([
    [401, /rejected the configured credentials \(AI_API_KEY\)/],
    [404, /EXTRACTION_MODEL was not found/],
    [429, /rate limit/],
    [500, /HTTP 500/],
  ])("maps HTTP %i to a safe message without echoing the provider body", async (status, message) => {
    const fetchImpl = vi.fn(async () => respond({ error: { message: "key sk-secret-test-key invalid" } }, status));
    const result = await provider(fetchImpl as unknown as typeof fetch).extractIndicators(request);
    expect(result).toMatchObject({ success: false, kind: "http", error: expect.stringMatching(message) });
    expect(JSON.stringify(result)).not.toContain("sk-secret");
  });

  it.each([
    ["network failure", () => Promise.reject(new TypeError("fetch failed")), "network"],
    ["non-JSON body", () => Promise.resolve(new Response("<html>", { status: 200 })), "invalid_response"],
    ["refusal", () => Promise.resolve(respond({ choices: [{ message: { content: null, refusal: "no" } }] })), "invalid_response"],
    ["content not JSON", () => Promise.resolve(respond(completion("not json"))), "invalid_response"],
    ["schema-invalid JSON", () => Promise.resolve(respond(completion({ indicators: [{ type: "email", value: "x", confidence: 2, source: "report" }] }))), "invalid_response"],
  ])("returns { success: false } on %s", async (_label, impl, kind) => {
    const result = await provider(vi.fn(impl) as unknown as typeof fetch).extractIndicators(request);
    expect(result).toMatchObject({ success: false, kind });
  });
});

describe("OpenAIExtractionProvider.extractTextFromImage", () => {
  it("sends the image as a base64 data URL to the vision-capable model", async () => {
    const fetchImpl = vi.fn(async () => respond(completion("Telegram: @NovaTradeCapital")));
    const result = await provider(fetchImpl as unknown as typeof fetch).extractTextFromImage({ base64: "iVBORw0KGgo=", mimeType: "image/png" });

    expect(result).toEqual({ success: true, data: "Telegram: @NovaTradeCapital" });
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.model).toBe("configured-model-id");
    expect(body.messages[0].content).toMatch(/Do not describe the image/);
    expect(body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } });
  });

  it("reports provider errors and timeouts as failures", async () => {
    const http = await provider(vi.fn(async () => respond({}, 503)) as unknown as typeof fetch).extractTextFromImage({ base64: "", mimeType: "image/jpeg" });
    expect(http).toMatchObject({ success: false, kind: "http" });
  });
});

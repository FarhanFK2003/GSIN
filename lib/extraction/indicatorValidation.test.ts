import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildSources, isGrounded, responseJsonSchema, validateExtractionResponse } from "./indicatorValidation";
import { INDICATOR_TYPES } from "./types";

const request = {
  reportId: "r",
  reportText: "NovaTrade Capital\n\nCaller from +1 555 0147 pushed https://novatrade-capital.com/invest",
  evidenceTexts: [
    { evidenceFileId: "ev-1", fileName: "chat.txt", textContent: "Join telegram NovaTradeCapital now", extractionPath: "direct_text" as const },
  ],
};
const sources = buildSources(request);

describe("buildSources / responseJsonSchema", () => {
  it("labels the report and each evidence file with a fixed source id", () => {
    expect(sources.map((s) => [s.id, s.evidenceFileId])).toEqual([
      ["report", null],
      ["evidence_1", "ev-1"],
    ]);
  });

  it("restricts types and sources in the strict JSON schema", () => {
    const schema = responseJsonSchema(["report", "evidence_1"]);
    const item = schema.properties.indicators.items;
    expect(item.additionalProperties).toBe(false);
    expect(item.properties.type.enum).toEqual([...INDICATOR_TYPES]);
    expect(item.properties.source.enum).toEqual(["report", "evidence_1"]);
  });
});

describe("validateExtractionResponse", () => {
  it("maps grounded indicators to their source with provenance", () => {
    const result = validateExtractionResponse(
      {
        indicators: [
          { type: "url", value: "https://novatrade-capital.com/invest", confidence: 0.95, source: "report" },
          { type: "social_media_account", value: "@NovaTradeCapital", confidence: 0.7, source: "evidence_1" },
          { type: "phone_number", value: " +1 555 0147 ", confidence: 0.3, source: "report" },
        ],
      },
      sources,
      "model-x",
    );
    expect(result).toEqual({
      ok: true,
      dropped: 0,
      indicators: [
        { indicatorType: "url", rawValue: "https://novatrade-capital.com/invest", confidence: 0.95, evidenceFileId: null, extractionModelId: "model-x" },
        { indicatorType: "social_media_account", rawValue: "@NovaTradeCapital", confidence: 0.7, evidenceFileId: "ev-1", extractionModelId: "model-x" },
        { indicatorType: "phone_number", rawValue: "+1 555 0147", confidence: 0.3, evidenceFileId: null, extractionModelId: "model-x" },
      ],
    });
  });

  it("drops hallucinated values that do not appear in the cited source", () => {
    const result = validateExtractionResponse(
      {
        indicators: [
          { type: "url", value: "https://invented.example", confidence: 0.99, source: "report" },
          { type: "phone_number", value: "+1 555 0147", confidence: 0.9, source: "evidence_1" }, // wrong source
        ],
      },
      sources,
      "m",
    );
    expect(result).toEqual({ ok: true, indicators: [], dropped: 2 });
  });

  it("drops unknown sources, blank or control-character values, and collapses duplicates", () => {
    const result = validateExtractionResponse(
      {
        indicators: [
          { type: "url", value: "https://novatrade-capital.com/invest", confidence: 0.9, source: "evidence_9" },
          { type: "url", value: "   ", confidence: 0.9, source: "report" },
          { type: "url", value: "novatrade\u0000capital", confidence: 0.9, source: "report" },
          { type: "company_identity", value: "NovaTrade Capital", confidence: 0.9, source: "report" },
          { type: "company_identity", value: "NovaTrade Capital", confidence: 0.6, source: "report" },
        ],
      },
      sources,
      "m",
    );
    expect(result.ok && result.indicators.map((i) => i.rawValue)).toEqual(["NovaTrade Capital"]);
    expect(result.ok && result.dropped).toBe(3);
  });

  it.each([
    ["not an object", "indicators"],
    ["missing list", {}],
    ["extra top-level key", { indicators: [], note: "x" }],
    ["unknown type", { indicators: [{ type: "email", value: "a", confidence: 0.5, source: "report" }] }],
    ["confidence > 1", { indicators: [{ type: "url", value: "a", confidence: 1.2, source: "report" }] }],
    ["confidence NaN", { indicators: [{ type: "url", value: "a", confidence: Number.NaN, source: "report" }] }],
    ["extra item key", { indicators: [{ type: "url", value: "a", confidence: 0.5, source: "report", fraud: true }] }],
    ["too many", { indicators: Array.from({ length: 201 }, () => ({ type: "url", value: "a", confidence: 0.5, source: "report" })) }],
  ])("rejects schema-invalid output: %s", (_label, raw) => {
    expect(validateExtractionResponse(raw, sources, "m")).toEqual({
      ok: false,
      error: "The AI response did not match the required indicator schema.",
    });
  });

  // Feature: gsin-fraud-intelligence-platform, Property 5 (mapping half): every accepted
  // indicator carries its source reference and extraction model id.
  it("property: accepted indicators always carry provenance and a confidence in [0,1]", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            type: fc.constantFrom(...INDICATOR_TYPES),
            pick: fc.constantFrom("NovaTrade Capital", "+1 555 0147", "NovaTradeCapital", "made-up-value"),
            confidence: fc.double({ min: 0, max: 1, noNaN: true }),
            source: fc.constantFrom("report", "evidence_1"),
          }),
          { maxLength: 30 },
        ),
        (items) => {
          const result = validateExtractionResponse(
            { indicators: items.map((i) => ({ type: i.type, value: i.pick, confidence: i.confidence, source: i.source })) },
            sources,
            "model-p",
          );
          if (!result.ok) return false;
          return result.indicators.every(
            (ind) =>
              ind.extractionModelId === "model-p" &&
              ind.confidence >= 0 &&
              ind.confidence <= 1 &&
              (ind.evidenceFileId === null || ind.evidenceFileId === "ev-1") &&
              isGrounded(ind.rawValue, (ind.evidenceFileId ? sources[1] : sources[0]).text),
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("isGrounded", () => {
  it("tolerates whitespace/case, a leading @ and a URL scheme", () => {
    expect(isGrounded("@NovaTradeCapital", "telegram: novatradecapital")).toBe(true);
    expect(isGrounded("https://www.novatrade-capital.com", "visit novatrade-capital.com")).toBe(true);
    expect(isGrounded("+1 555 0147", "call +15550147")).toBe(true);
    expect(isGrounded("other.example", "visit novatrade-capital.com")).toBe(false);
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateReportSubmission } from "./reportValidation";

const base = { title: "NovaTrade Capital", description: "Cold call promising 40% returns.", manualUrls: "", manualPhones: "" };

describe("validateReportSubmission", () => {
  it("accepts a text-only report (no URLs, phones or files)", () => {
    expect(validateReportSubmission(base)).toEqual({
      success: true,
      data: { title: base.title, description: base.description, manualUrls: [], manualPhones: [] },
    });
  });

  it("identifies a missing description by field", () => {
    const result = validateReportSubmission({ ...base, description: undefined });
    expect(result).toEqual({ success: false, fieldErrors: { description: "Description is required." } });
  });

  it("requires a title", () => {
    const result = validateReportSubmission({ ...base, title: "   " });
    expect(result).toEqual({ success: false, fieldErrors: { title: "Title is required." } });
  });

  it("strips NUL bytes and trims", () => {
    const result = validateReportSubmission({ ...base, description: "  real\u0000 text \u0000 " });
    expect(result.success && result.data.description).toBe("real text");
  });

  it("treats a description that is only NUL bytes and whitespace as missing", () => {
    const result = validateReportSubmission({ ...base, description: "\u0000 \u0000\n" });
    expect(result.success).toBe(false);
  });

  it("enforces the 10,000-character maximum after sanitizing", () => {
    expect(validateReportSubmission({ ...base, description: "x".repeat(10_000) }).success).toBe(true);
    const over = validateReportSubmission({ ...base, description: "x".repeat(10_001) });
    expect(over).toEqual({
      success: false,
      fieldErrors: { description: "Description must be 10,000 characters or fewer." },
    });
  });

  it("parses manual URLs and phones one per line, ignoring blank lines", () => {
    const result = validateReportSubmission({
      ...base,
      manualUrls: "https://novatrade-capital.com/invest\r\n\n novatrade-investments.net/portal \n",
      manualPhones: "+1 555 0147\n+44 1632 960123",
    });
    expect(result.success && result.data).toMatchObject({
      manualUrls: ["https://novatrade-capital.com/invest", "novatrade-investments.net/portal"],
      manualPhones: ["+1 555 0147", "+44 1632 960123"],
    });
  });

  it("rejects malformed manual entries by field", () => {
    expect(validateReportSubmission({ ...base, manualUrls: "https://a.example/with space" })).toMatchObject({
      success: false,
      fieldErrors: { manualUrls: expect.stringMatching(/spaces/) },
    });
    expect(validateReportSubmission({ ...base, manualPhones: "call me maybe" })).toMatchObject({
      success: false,
      fieldErrors: { manualPhones: expect.any(String) },
    });
    expect(validateReportSubmission({ ...base, manualPhones: "+1 23" })).toMatchObject({
      success: false,
      fieldErrors: { manualPhones: "Phone numbers must contain at least 5 digits." },
    });
  });

  it("limits manual entries to 20 each", () => {
    const urls = Array.from({ length: 21 }, (_, i) => `https://x${i}.example`).join("\n");
    expect(validateReportSubmission({ ...base, manualUrls: urls })).toMatchObject({
      success: false,
      fieldErrors: { manualUrls: "Enter at most 20 URLs." },
    });
  });

  // Feature: gsin-fraud-intelligence-platform, Property 10: Missing Description Rejected
  it("Property 10: every empty or whitespace-only description is rejected on the description field", () => {
    const whitespace = fc.constantFrom(" ", "\t", "\n", "\r", "\u0000", " ", " ", "﻿");
    fc.assert(
      fc.property(fc.array(whitespace, { maxLength: 200 }), fc.string({ minLength: 1 }), (chars, title) => {
        fc.pre(title.replace(/\u0000/g, "").trim().length > 0);
        const result = validateReportSubmission({ ...base, title, description: chars.join("") });
        return result.success === false && result.fieldErrors.description === "Description is required.";
      }),
      { numRuns: 200 },
    );
  });
});

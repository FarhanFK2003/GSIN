import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CITATION_BLOCKED_MESSAGE,
  CitationValidationError,
  GuardrailError,
  INVESTIGATION_DISCLAIMER,
  checkWording,
  extractCitations,
  validateCitations,
} from "./citations";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const R1 = id(1);
const R2 = id(2);
const I1 = id(11);
const I2 = id(12);
const I9 = id(19); // belongs to a selected report but is not shared
const scope = { reportIds: [R1, R2], indicatorIds: [I1, I2, I9], sharedIndicatorIds: [I1, I2] };

describe("extractCitations", () => {
  it("finds report and indicator markers, deduplicated, case-insensitive", () => {
    const text = `A [[report:${R1}]] b [[indicator:${I1}]] c [[REPORT:${R1.toUpperCase()}]] [[report:${R2}]] [[indicator:bad]] [[other:${R1}]]`;
    expect(extractCitations(text)).toEqual({ reports: [R1, R2], indicators: [I1] });
  });
});

describe("validateCitations (Property 12 + integrity)", () => {
  it("accepts a summary citing every report and a shared indicator", () => {
    expect(validateCitations(`[[report:${R1}]] and [[report:${R2}]] share [[indicator:${I1}]] and [[indicator:${I9}]]`, scope)).toEqual({
      reports: [R1, R2],
      indicators: [I1, I9],
    });
  });

  it.each([
    ["no_citations", "No markers here."],
    ["report_uncited", `[[report:${R1}]] [[indicator:${I1}]]`],
    ["no_shared_indicator", `[[report:${R1}]] [[report:${R2}]] [[indicator:${I9}]]`],
    ["no_shared_indicator", `[[report:${R1}]] [[report:${R2}]]`],
    ["unknown_citation", `[[report:${R1}]] [[report:${R2}]] [[indicator:${I1}]] [[report:${id(99)}]]`],
    ["unknown_citation", `[[report:${R1}]] [[report:${R2}]] [[indicator:${id(98)}]]`],
  ])("blocks with reason %s", (reason, text) => {
    try {
      validateCitations(text, scope);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CitationValidationError);
      expect((error as CitationValidationError).reason).toBe(reason);
      expect((error as Error).message).toBe(CITATION_BLOCKED_MESSAGE);
    }
  });

  it("property: blocked iff a requested report is uncited or no shared indicator is cited (markers within scope)", () => {
    const reportIds = [R1, R2, id(3)];
    const shared = [I1, I2];
    const all = [...shared, I9];
    fc.assert(
      fc.property(
        fc.subarray(reportIds),
        fc.subarray(all),
        fc.array(fc.constantFrom("Some text. ", "More text.\n", ""), { maxLength: 4 }),
        (citedReports, citedIndicators, filler) => {
          const markers = [...citedReports.map((r) => `[[report:${r}]]`), ...citedIndicators.map((i) => `[[indicator:${i}]]`)];
          const text = markers.map((m, n) => `${filler[n % Math.max(filler.length, 1)] ?? ""}${m}`).join(" ");
          const covered = reportIds.every((r) => citedReports.includes(r)) && citedIndicators.some((i) => shared.includes(i));
          let blocked = false;
          try {
            validateCitations(text, { reportIds, indicatorIds: all, sharedIndicatorIds: shared });
          } catch (error) {
            expect(error).toBeInstanceOf(CitationValidationError);
            blocked = true;
          }
          expect(blocked).toBe(!covered);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("wording guardrail", () => {
  it.each([
    "The company is guilty of fraud.",
    "The operator was convicted last year.",
    "These people are scammers.",
    "The owner committed fraud against victims.",
    "This is a confirmed match between the reports.",
    "The shared phone number proves a single operator.",
  ])("blocks: %s", (text) => {
    expect(() => checkWording(text)).toThrow(GuardrailError);
  });

  it.each([
    "Both reports list the same phone number, which an analyst should verify.",
    "The URLs are similar (potential lead) and remain unconfirmed.",
    "Victims allege they were defrauded; the reports describe a scam scheme.",
  ])("allows neutral, attributed wording: %s", (text) => {
    expect(() => checkWording(text)).not.toThrow();
  });

  it("the mandatory disclaimer says findings are leads, not legal determinations, with no automated accusation", () => {
    expect(INVESTIGATION_DISCLAIMER).toContain("investigative leads, not legal determinations");
    expect(INVESTIGATION_DISCLAIMER).toContain("No automated accusation of criminal activity is made");
    expect(INVESTIGATION_DISCLAIMER).toContain("similarity leads are unconfirmed");
  });
});

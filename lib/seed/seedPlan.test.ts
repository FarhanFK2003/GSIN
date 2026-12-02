import { readFileSync } from "node:fs";
import { parsePhoneNumberWithError } from "libphonenumber-js/max";
import { describe, expect, it } from "vitest";
import { classifyPair, proposeMatches } from "@/lib/matching/matchRules";
import { evaluateIndependence } from "@/lib/matching/independenceChecker";
import {
  EXPECTED_RELATIONSHIPS,
  SEED_ANALYSTS,
  SEED_EVIDENCE,
  SEED_INDICATOR_INPUTS,
  SEED_REPORTS,
  seedIndicators,
  seedObjectName,
  sha256Hex,
} from "./seedPlan";
import { renderSeedVerifySql } from "./seedVerifySql";

describe("fictional phone numbers (Task 11 decision)", () => {
  it.each([
    ["+1 202 555 0147", "+12025550147", "US"],
    ["+44 20 7946 0123", "+442079460123", "GB"],
  ])("%s passes the production validation (libphonenumber-js/max isValid)", (raw, e164, country) => {
    const phone = parsePhoneNumberWithError(raw);
    expect(phone.isValid()).toBe(true);
    expect(phone.number).toBe(e164);
    expect(phone.country).toBe(country);
  });

  it("uses only the reserved fictional ranges: NANP 555-0100..0199 and Ofcom London drama 020 7946 0000..0999", () => {
    for (const i of seedIndicators().filter((x) => x.type === "phone_number")) {
      expect(/^\+1\d{3}55501\d{2}$/.test(i.normalizedValue) || /^\+442079460\d{3}$/.test(i.normalizedValue)).toBe(true);
    }
  });

  it("the design's original examples fail the production validation (why they were replaced)", () => {
    expect(parsePhoneNumberWithError("+1 555 0147").isValid()).toBe(false);
    expect(parsePhoneNumberWithError("+44 1632 960123").isValid()).toBe(false);
  });
});

describe("seed plan", () => {
  const indicators = seedIndicators();

  it("every indicator normalizes with the production rules", () => {
    expect(indicators).toHaveLength(SEED_INDICATOR_INPUTS.length);
    expect(Object.fromEntries(indicators.map((i) => [i.seedKey, i.normalizedValue]))).toMatchObject({
      "seed:indicator:A:url": "https://novatrade-capital.com/invest",
      "seed:indicator:A:telegram": "novatradecapital",
      "seed:indicator:A:company": "novatrade capital llc",
      "seed:indicator:A:wallet": "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      "seed:indicator:C:wallet": "0x71c7656ec7ab88b098defb751b7401b5f6d8976f",
      "seed:indicator:B:portal": "https://novatrade-investments.net/portal",
      "seed:indicator:C:portal": "https://novatrade-investments.org/portal",
    });
  });

  it("seed keys are unique and deterministic", () => {
    const keys = [...SEED_REPORTS.map((r) => r.seedKey), ...SEED_EVIDENCE.map((e) => e.seedKey), ...SEED_INDICATOR_INPUTS.map((i) => i.seedKey)];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => /^seed:(report|evidence|indicator):[A-C](:[a-z0-9]+)?$/.test(k))).toBe(true);
    expect(seedObjectName("seed:evidence:A:1")).toBe(seedObjectName("seed:evidence:A:1"));
    expect(seedObjectName("seed:evidence:A:1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(seedObjectName("seed:evidence:A:1")).not.toBe(seedObjectName("seed:evidence:B:1"));
  });

  it("each indicator appears verbatim in its evidence file (evidence supports the indicator)", () => {
    for (const i of SEED_INDICATOR_INPUTS) {
      const file = SEED_EVIDENCE.find((e) => e.seedKey === i.evidence)!;
      expect(file.report).toBe(i.report);
      expect(file.content).toContain(i.rawValue);
    }
  });

  it("evidence contents differ (distinct hashes → independence possible)", () => {
    expect(new Set(SEED_EVIDENCE.map((e) => sha256Hex(e.content))).size).toBe(SEED_EVIDENCE.length);
  });

  it("fictional identities only: reserved .example emails, fictional-seed markers in every file and report", () => {
    expect(SEED_ANALYSTS.every((a) => a.email.endsWith(".example"))).toBe(true);
    expect(SEED_EVIDENCE.every((e) => e.content.includes("GSIN seed data"))).toBe(true);
    expect(SEED_REPORTS.every((r) => r.description.includes("Fictional seed report"))).toBe(true);
  });

  it("the production match rules propose exactly the seven expected relationships", () => {
    const matchable = indicators.map((i) => ({ id: i.seedKey, reportId: i.report, type: i.type, normalizedValue: i.normalizedValue }));
    const proposed = proposeMatches(matchable, matchable).map((p) => `${p.type}:${[p.a.id, p.b.id].sort().join("~")}`).sort();
    const expected = EXPECTED_RELATIONSHIPS.map((r) => `${r.type}:${[...r.indicators].sort().join("~")}`).sort();
    expect(proposed).toEqual(expected);
    const lead = proposeMatches(matchable, matchable).find((p) => p.type === "similarity_lead")!;
    expect(lead.score).toBe(0.9); // TLD-only difference (.net vs .org)
  });

  it("independence: A~B share an analyst; A~C and B~C are fully independent", () => {
    const prov = (report: "A" | "B" | "C") => {
      const r = SEED_REPORTS.find((x) => x.key === report)!;
      const e = SEED_EVIDENCE.find((x) => x.report === report)!;
      return { indicatorId: report, analystId: r.analyst, evidenceFileId: e.seedKey, contentHash: sha256Hex(e.content) };
    };
    expect(evaluateIndependence(prov("A"), prov("B"))).toEqual({ isIndependent: false, reason: "same_analyst" });
    expect(evaluateIndependence(prov("A"), prov("C"))).toEqual({ isIndependent: true });
    expect(evaluateIndependence(prov("B"), prov("C"))).toEqual({ isIndependent: true });
  });
});

describe("supabase/verify/task11_seed.sql", () => {
  it("is up to date with the seed plan (regenerate with scripts/generate-seed-verify-sql.ts)", () => {
    // Line endings may be CRLF after a Windows checkout (core.autocrlf).
    expect(readFileSync("supabase/verify/task11_seed.sql", "utf8").replace(/\r\n/g, "\n")).toBe(renderSeedVerifySql(classifyPair));
  });
});

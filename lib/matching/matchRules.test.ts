import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { INDICATOR_TYPES, type IndicatorType } from "@/lib/extraction/types";
import {
  URL_SIMILARITY_ALGORITHM,
  URL_SIMILARITY_SCORES,
  classifyPair,
  pairKey,
  parseUrlForSimilarity,
  proposeMatches,
  urlSimilarity,
  type MatchableIndicator,
} from "./matchRules";

const R1 = "10000000-0000-4000-8000-000000000001";
const R2 = "20000000-0000-4000-8000-000000000002";

let seq = 0;
function ind(reportId: string, type: IndicatorType, normalizedValue: string | null, id?: string): MatchableIndicator {
  return { id: id ?? `ind-${++seq}`, reportId, type, normalizedValue };
}

describe("exact_match", () => {
  it.each([
    ["url", "https://novatrade-capital.com/invest"],
    ["phone_number", "+12025550147"],
    ["social_media_account", "novatradecapital"],
    ["company_identity", "novatrade capital ltd"],
    ["crypto_wallet_address", "0x52908400098527886e0f7030069857d2e4169ee7"],
  ] as [IndicatorType, string][])("identical normalized %s values across reports → exact_match, score 1.0", (type, value) => {
    expect(classifyPair(ind(R1, type, value), ind(R2, type, value))).toEqual({ type: "exact_match", score: 1 });
  });

  it("different values of the same type → nothing (non-URL types never produce leads)", () => {
    expect(classifyPair(ind(R1, "phone_number", "+12025550147"), ind(R2, "phone_number", "+12025550148"))).toBeNull();
    expect(classifyPair(ind(R1, "social_media_account", "nova"), ind(R2, "social_media_account", "nova1"))).toBeNull();
  });

  it("identical values of different types → nothing", () => {
    expect(classifyPair(ind(R1, "social_media_account", "novatrade"), ind(R2, "company_identity", "novatrade"))).toBeNull();
  });

  it("NULL normalized values (unparseable / pending) never match, even with each other", () => {
    expect(classifyPair(ind(R1, "phone_number", null), ind(R2, "phone_number", null))).toBeNull();
    expect(classifyPair(ind(R1, "phone_number", null), ind(R2, "phone_number", "+12025550147"))).toBeNull();
  });

  it("same-report pairs are never related", () => {
    expect(classifyPair(ind(R1, "url", "https://a.example/"), ind(R1, "url", "https://a.example/"))).toBeNull();
    expect(classifyPair(ind(R1, "url", "https://www.novatrade.com/"), ind(R1, "url", "https://novatrade.net/"))).toBeNull();
  });
});

describe("url_tld_subdomain_v1", () => {
  it("TLD-only difference → 0.9", () => {
    expect(urlSimilarity("https://novatrade-investments.net/portal", "https://novatrade-investments.org/portal")).toBe(URL_SIMILARITY_SCORES.tldOnly);
  });
  it("subdomain-only difference → 0.8 (including none vs www)", () => {
    expect(urlSimilarity("https://www.novatrade.com/x", "https://app.novatrade.com/x")).toBe(URL_SIMILARITY_SCORES.subdomainOnly);
    expect(urlSimilarity("https://novatrade.com/", "https://www.novatrade.com/")).toBe(URL_SIMILARITY_SCORES.subdomainOnly);
  });
  it("TLD and subdomain difference → 0.7", () => {
    expect(urlSimilarity("https://www.novatrade.com/", "https://login.novatrade.co.uk/")).toBe(URL_SIMILARITY_SCORES.tldAndSubdomain);
  });
  it("recognizes two-label suffixes (co.uk vs com)", () => {
    expect(parseUrlForSimilarity("https://pay.novatrade.co.uk/a")).toMatchObject({ core: "novatrade", suffix: "co.uk", subdomain: "pay" });
  });
  it.each([
    ["different registrable label", "https://novatrade.com/", "https://novatrades.com/"],
    ["different path", "https://novatrade.com/a", "https://novatrade.net/b"],
    ["different query", "https://novatrade.com/?a=1", "https://novatrade.net/?a=2"],
    ["different scheme", "http://novatrade.com/", "https://novatrade.net/"],
    ["different port", "https://novatrade.com:8443/", "https://novatrade.net/"],
    ["unrelated hosts", "https://example.com/", "https://novatrade.com/"],
    ["identical (exact, not a lead)", "https://novatrade.com/", "https://novatrade.com/"],
    ["IP hosts", "https://10.0.0.1/", "https://10.0.0.2/"],
    ["short core", "https://ab.com/", "https://ab.net/"],
    ["unparseable", "not a url", "https://novatrade.com/"],
  ])("%s → no lead", (_label, a, b) => {
    expect(urlSimilarity(a, b)).toBeNull();
  });
  it("leads are only produced for URLs", () => {
    expect(classifyPair(ind(R1, "url", "https://novatrade.com/"), ind(R2, "url", "https://novatrade.net/"))).toEqual({
      type: "similarity_lead",
      score: 0.9,
      algorithm: URL_SIMILARITY_ALGORITHM,
    });
    expect(classifyPair(ind(R1, "company_identity", "https://novatrade.com/"), ind(R2, "company_identity", "https://novatrade.net/"))).toBeNull();
  });
});

describe("proposeMatches", () => {
  it("orders each pair canonically (A = lower report id) and deduplicates", () => {
    const x = ind(R2, "url", "https://novatrade.com/", "x");
    const y = ind(R1, "url", "https://novatrade.com/", "y");
    const proposals = proposeMatches([x], [y, y]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ type: "exact_match", score: 1, algorithm: null, a: { id: "y" }, b: { id: "x" } });
  });
  it("produces nothing for unconnected reports", () => {
    expect(
      proposeMatches(
        [ind(R1, "url", "https://alpha-shop.com/"), ind(R1, "phone_number", "+12025550147")],
        [ind(R2, "url", "https://beta-store.net/"), ind(R2, "phone_number", "+447946000000")],
      ),
    ).toEqual([]);
  });
});

// --- Properties -------------------------------------------------------------------------

const REPORTS = ["r1", "r2", "r3"];
const urlArb = fc
  .tuple(
    fc.constantFrom("", "www.", "app."),
    fc.constantFrom("novatrade", "scamco", "alpha-pay"),
    fc.constantFrom("com", "net", "co.uk"),
    fc.constantFrom("/", "/login"),
  )
  .map(([sub, core, tld, path]) => `https://${sub}${core}.${tld}${path}`);

const indicatorArb: fc.Arbitrary<Omit<MatchableIndicator, "id">> = fc.oneof(
  fc.record({ reportId: fc.constantFrom(...REPORTS), type: fc.constant<IndicatorType>("url"), normalizedValue: fc.option(urlArb, { nil: null }) }),
  fc.record({
    reportId: fc.constantFrom(...REPORTS),
    type: fc.constantFrom<IndicatorType>(...INDICATOR_TYPES.filter((t) => t !== "url")),
    normalizedValue: fc.option(fc.constantFrom("v1", "v2", "https://novatrade.com/"), { nil: null }),
  }),
);

const setsArb = fc
  .array(indicatorArb, { maxLength: 14 })
  .map((list) => list.map((x, i) => ({ ...x, id: `i${i}` })));

describe("Property 3: Matching Correctness (Requirements 3.1, 3.2, 3.5)", () => {
  it("relates exactly the cross-report pairs with identical normalized values of the same type, or URL leads", () => {
    fc.assert(
      fc.property(setsArb, (all) => {
        const own = all.filter((x) => x.reportId === "r1");
        const others = all.filter((x) => x.reportId !== "r1");
        const proposals = proposeMatches(own, others);
        const keys = new Set(proposals.map((p) => pairKey(p.a, p.b)));
        for (const x of own) {
          for (const y of others) {
            const shouldExact = x.type === y.type && x.normalizedValue !== null && x.normalizedValue === y.normalizedValue;
            const shouldLead =
              !shouldExact &&
              x.type === "url" &&
              y.type === "url" &&
              x.normalizedValue !== null &&
              y.normalizedValue !== null &&
              urlSimilarity(x.normalizedValue, y.normalizedValue) !== null;
            expect(keys.has(pairKey(x, y))).toBe(shouldExact || shouldLead);
          }
        }
        expect(keys.size).toBe(proposals.length); // no duplicates
      }),
      { numRuns: 300 },
    );
  });

  it("is symmetric: matching A against B and B against A yields the same relationships", () => {
    fc.assert(
      fc.property(setsArb, (all) => {
        const a = all.filter((x) => x.reportId === "r1");
        const b = all.filter((x) => x.reportId === "r2");
        const ab = proposeMatches(a, b).map((p) => [pairKey(p.a, p.b), p.type, p.score]);
        const ba = proposeMatches(b, a).map((p) => [pairKey(p.a, p.b), p.type, p.score]);
        expect(ab).toEqual(ba);
      }),
      { numRuns: 300 },
    );
  });
});

describe("Property 4: Match Type Assignment (Requirement 3.6)", () => {
  it("exact_match has score 1 and no algorithm; similarity_lead is URL-only with score in (0,1) and an algorithm", () => {
    fc.assert(
      fc.property(setsArb, (all) => {
        for (const p of proposeMatches(all.filter((x) => x.reportId === "r1"), all.filter((x) => x.reportId !== "r1"))) {
          expect(p.a.type).toBe(p.b.type);
          expect(p.a.normalizedValue).not.toBeNull();
          expect(p.b.normalizedValue).not.toBeNull();
          if (p.type === "exact_match") {
            expect(p.score).toBe(1);
            expect(p.algorithm).toBeNull();
            expect(p.a.normalizedValue).toBe(p.b.normalizedValue);
          } else {
            expect(p.a.type).toBe("url");
            expect(p.score).toBeGreaterThan(0);
            expect(p.score).toBeLessThan(1);
            expect(p.algorithm).toBe(URL_SIMILARITY_ALGORITHM);
            expect(p.a.normalizedValue).not.toBe(p.b.normalizedValue);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("Property 13: No Self-Relationships (Requirement 3.2)", () => {
  it("never proposes a pair within one report, even when the candidate list includes the report itself", () => {
    fc.assert(
      fc.property(setsArb, (all) => {
        for (const p of proposeMatches(all, all)) {
          expect(p.a.reportId).not.toBe(p.b.reportId);
          expect(p.a.reportId < p.b.reportId).toBe(true);
          expect(p.a.id).not.toBe(p.b.id);
        }
      }),
      { numRuns: 300 },
    );
  });
});

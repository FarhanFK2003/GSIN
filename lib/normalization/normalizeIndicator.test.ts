import fc from "fast-check";
import { getCountries, getExampleNumber, parsePhoneNumberWithError } from "libphonenumber-js/max";
import examples from "libphonenumber-js/examples.mobile.json";
import { describe, expect, it } from "vitest";
import { INDICATOR_TYPES } from "@/lib/extraction/types";
import {
  NORMALIZATION_RULES,
  normalizeCompanyName,
  normalizeCryptoAddress,
  normalizeIndicator,
  normalizeIndicatorDetailed,
  normalizePhone,
  normalizeSocialAccount,
  normalizeUrl,
} from "./normalizeIndicator";

describe("URL canonicalization", () => {
  it.each([
    ["lower-cases scheme and host, keeps path case", "HTTPS://NovaTrade-Capital.COM/Invest", "https://novatrade-capital.com/Invest"],
    ["strips default ports", "https://novatrade-capital.com:443/invest", "https://novatrade-capital.com/invest"],
    ["strips default http port", "http://example.com:80/", "http://example.com/"],
    ["keeps non-default ports", "https://example.com:8443/x", "https://example.com:8443/x"],
    ["drops tracking parameters", "https://x.example/p?utm_source=ad&id=7&fbclid=abc&UTM_Campaign=z", "https://x.example/p?id=7"],
    ["orders remaining parameters", "https://x.example/p?b=2&a=1&a=0", "https://x.example/p?a=0&a=1&b=2"],
    ["removes an empty query", "https://x.example/p?utm_source=ad", "https://x.example/p"],
    ["drops the fragment", "https://x.example/p#section", "https://x.example/p"],
    ["drops credentials (host is what matters)", "https://paypal.com:secret@evil.example/login", "https://evil.example/login"],
    ["resolves dot segments", "https://x.example/a/./b/../c", "https://x.example/a/c"],
    ["keeps trailing slashes", "https://x.example/invest/", "https://x.example/invest/"],
    ["adds the root path", "https://x.example", "https://x.example/"],
    ["removes a trailing dot in the host", "https://x.example./p", "https://x.example/p"],
    ["reads scheme-less values as https", "novatrade-capital.com/invest", "https://novatrade-capital.com/invest"],
    ["encodes internationalized hosts", "https://bücher.example/", "https://xn--bcher-kva.example/"],
    ["trims surrounding whitespace", "  https://x.example/p  ", "https://x.example/p"],
    ["accepts IPv4 hosts", "http://203.0.113.7/a", "http://203.0.113.7/a"],
  ])("%s", (_label, raw, expected) => {
    expect(normalizeUrl(raw)).toBe(expected);
  });

  it.each([
    ["javascript: URLs", "javascript:alert(1)"],
    ["mailto: (not a URL indicator)", "mailto:a@b.example"],
    ["ftp", "ftp://files.example/a"],
    ["data URLs", "data:text/html,hi"],
    ["inner whitespace", "https://x.example/a b"],
    ["single-label hosts", "https://localhost/a"],
    ["empty", "   "],
    ["garbage", "http://"],
  ])("rejects %s", (_label, raw) => {
    expect(normalizeUrl(raw)).toBeNull();
  });

  it("does not merge different paths or schemes", () => {
    expect(normalizeUrl("https://x.example/a")).not.toBe(normalizeUrl("https://x.example/A"));
    expect(normalizeUrl("http://x.example/")).not.toBe(normalizeUrl("https://x.example/"));
    expect(normalizeUrl("https://x.example/a?ref=1")).toBe("https://x.example/a?ref=1"); // not a tracking param
  });
});

describe("phone normalization (libphonenumber-js, E.164)", () => {
  it.each([
    ["+1 202 555 0147", "+12025550147"],
    ["+1 (202) 555-0147", "+12025550147"],
    ["tel:+1-202-555-0147", "+12025550147"],
    ["+44 20 7946 0958", "+442079460958"],
    ["  +12025550147 ", "+12025550147"],
  ])("%s → %s", (raw, expected) => {
    expect(normalizePhone(raw)).toBe(expected);
  });

  it.each([
    ["too short for its country", "+1 555 0147"],
    ["unassigned-pattern UK number", "+44 1632 960123"],
    ["no country code (no default country is assumed)", "202-555-0147"],
    ["letters", "call me"],
    ["empty", ""],
    ["absurdly long", `+1${"2".repeat(80)}`],
  ])("rejects %s", (_label, raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });

  // Feature: gsin-fraud-intelligence-platform, Property 2: Phone E.164 Round Trip
  it("Property 2: valid numbers in any common format round-trip to the same E.164 value", () => {
    const countries = getCountries().filter((c) => getExampleNumber(c, examples));
    fc.assert(
      fc.property(fc.constantFrom(...countries), fc.integer({ min: 0, max: 3 }), (country, style) => {
        const example = getExampleNumber(country, examples)!;
        const e164 = example.number as string;
        const variants = [e164, example.formatInternational(), example.formatInternational().replace(/ /g, "-"), `tel:${e164}`];
        const normalized = normalizePhone(variants[style]);
        if (normalized !== e164) return false;
        // Round trip: parsing the normalized value yields the same canonical representation.
        return parsePhoneNumberWithError(normalized).number === normalized && normalizePhone(normalized) === normalized;
      }),
      { numRuns: 400 },
    );
  });
});

describe("social, company and crypto identifiers", () => {
  it("social accounts: case-insensitive, leading @ removed, whitespace/compatibility forms folded", () => {
    expect(normalizeSocialAccount("@NovaTradeCapital")).toBe("novatradecapital");
    expect(normalizeSocialAccount("  NovaTradeCapital ")).toBe("novatradecapital");
    expect(normalizeSocialAccount("@@NovaTrade")).toBe("novatrade");
    expect(normalizeSocialAccount("＠ＮｏｖａＴｒａｄｅ")).toBe("novatrade"); // fullwidth forms (NFKC)
    expect(normalizeSocialAccount("@")).toBeNull();
  });

  it("company names: case/whitespace-insensitive, punctuation preserved", () => {
    expect(normalizeCompanyName("NovaTrade   Capital LLC")).toBe("novatrade capital llc");
    expect(normalizeCompanyName("NOVATRADE CAPITAL LLC")).toBe("novatrade capital llc");
    expect(normalizeCompanyName("NovaTrade Capital, LLC")).toBe("novatrade capital, llc");
    expect(normalizeCompanyName("   ")).toBeNull();
  });

  it("crypto: EVM and bech32 are case-folded; case-sensitive formats pass through exactly", () => {
    expect(normalizeCryptoAddress("0x71C7656EC7ab88b098defB751B7401B5f6d8976F")).toEqual({
      normalizedValue: "0x71c7656ec7ab88b098defb751b7401b5f6d8976f",
      normalizationRule: NORMALIZATION_RULES.cryptoEvm,
    });
    expect(normalizeCryptoAddress("BC1QXY2KGDYGJRSQTZQ2N0YRF2493P83KKFJHX0WLH")).toEqual({
      normalizedValue: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      normalizationRule: NORMALIZATION_RULES.cryptoBech32,
    });
    // Base58 (legacy BTC) is case-sensitive: never lower-cased.
    expect(normalizeCryptoAddress(" 1BoatSLRHtKNngkdXEeobR76b53LETtpyT ")).toEqual({
      normalizedValue: "1BoatSLRHtKNngkdXEeobR76b53LETtpyT",
      normalizationRule: NORMALIZATION_RULES.cryptoPassthrough,
    });
    // Mixed-case bech32 is not a valid bech32 string: passed through unchanged.
    expect(normalizeCryptoAddress("bc1QXY2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh").normalizationRule).toBe(NORMALIZATION_RULES.cryptoPassthrough);
    expect(normalizeCryptoAddress("   ").normalizedValue).toBeNull();
  });
});

describe("normalizeIndicator / normalizeIndicatorDetailed", () => {
  it("returns null (design interface) but still reports the attempted rule", () => {
    expect(normalizeIndicator("phone_number", "+1 555 0147")).toBeNull();
    expect(normalizeIndicatorDetailed("phone_number", "+1 555 0147")).toEqual({
      normalizedValue: null,
      normalizationRule: "phone_e164_libphonenumber_v1",
    });
    expect(normalizeIndicator("url", "novatrade-capital.com/invest")).toEqual({
      normalizedValue: "https://novatrade-capital.com/invest",
      normalizationRule: "url_canonicalization_v1",
    });
  });

  it("never returns the reserved pending marker or a blank value", () => {
    fc.assert(
      fc.property(fc.constantFrom(...INDICATOR_TYPES), fc.string(), (type, raw) => {
        const outcome = normalizeIndicatorDetailed(type, raw);
        return (
          outcome.normalizationRule !== "pending_normalization" &&
          /_v\d+$/.test(outcome.normalizationRule) &&
          (outcome.normalizedValue === null || outcome.normalizedValue.trim() !== "")
        );
      }),
      { numRuns: 500 },
    );
  });

  // Feature: gsin-fraud-intelligence-platform, Property 1: Normalization Idempotence
  it("Property 1: normalize(normalize(x)) === normalize(x) for every type", () => {
    const interesting = fc.oneof(
      fc.string(),
      fc.fullUnicodeString({ maxLength: 40 }),
      fc.webUrl({ withQueryParameters: true, withFragments: true }),
      fc.constantFrom("@NovaTradeCapital", "+1 202 555 0147", "0x71C7656EC7ab88b098defB751B7401B5f6d8976F", "İSTANBUL Trading ǅ"),
    );
    fc.assert(
      fc.property(fc.constantFrom(...INDICATOR_TYPES), interesting, (type, raw) => {
        const first = normalizeIndicator(type, raw);
        if (first === null) return true;
        const second = normalizeIndicator(type, first.normalizedValue);
        return second !== null && second.normalizedValue === first.normalizedValue;
      }),
      { numRuns: 1000 },
    );
  });
});

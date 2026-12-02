// Indicator normalization engine (Task 6.1; Requirement 3.3; design "Normalization Engine
// Interface"). Pure and deterministic: the same (type, raw value) always yields the same
// result, and normalizing a normalized value returns it unchanged (Property 1).
//
// A null normalizedValue means "could not be normalized": the indicator keeps its raw and
// original values, is flagged for review and never participates in matching. The rule id
// is always returned (the rule that was applied or attempted) and is versioned so later
// rule changes are distinguishable in provenance.
import { parsePhoneNumberWithError } from "libphonenumber-js/max";
import type { IndicatorType } from "@/lib/extraction/types";

export const NORMALIZATION_RULES = {
  url: "url_canonicalization_v1",
  phone: "phone_e164_libphonenumber_v1",
  social: "social_handle_casefold_v1",
  company: "company_name_casefold_v1",
  cryptoEvm: "crypto_evm_lowercase_v1",
  cryptoBech32: "crypto_bech32_lowercase_v1",
  cryptoPassthrough: "crypto_passthrough_v1",
} as const;

export interface NormalizationResult {
  normalizedValue: string;
  normalizationRule: string;
}

export interface NormalizationOutcome {
  normalizedValue: string | null;
  normalizationRule: string;
}

// ---------------------------------------------------------------------------------------
// URL: deterministic canonicalization that keeps the resource identity (scheme, host, port,
// path, meaningful query) and removes only what does not change it.
// ---------------------------------------------------------------------------------------
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "twclid",
  "ttclid", "igshid", "mc_cid", "mc_eid", "_ga", "_gl", "_hsenc", "_hsmi", "mkt_tok", "srsltid",
]);

function isTrackingParam(name: string): boolean {
  const key = name.toLowerCase();
  return key.startsWith("utm_") || TRACKING_PARAMS.has(key);
}

const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const NON_WEB_SCHEME = /^(javascript|data|mailto|tel|file|blob|about|vbscript|sms|ftp):/i;

export function normalizeUrl(raw: string): string | null {
  const input = raw.trim();
  if (input === "" || /\s/.test(input) || NON_WEB_SCHEME.test(input)) return null;

  // Scheme-less values ("novatrade-capital.com/invest") are read as https.
  let url: URL;
  try {
    url = new URL(EXPLICIT_SCHEME.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  // Hostname is already lower-cased and IDN-encoded (punycode) by the URL parser.
  const host = url.hostname.replace(/\.$/, "");
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
  if (host === "" || (!host.includes(".") && !isIp)) return null;

  // Default ports are already dropped by the parser; other ports are meaningful.
  const port = url.port ? `:${url.port}` : "";

  // Query: drop tracking parameters, sort the rest by key then value (order-insensitive).
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !isTrackingParam(key))
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const query = new URLSearchParams(params).toString();

  // Credentials (user:pass@) and the fragment are not part of the resource identity and
  // are dropped; the raw value keeps them for review. Path case and trailing slashes are
  // preserved (they can be meaningful).
  return `${url.protocol}//${host}${port}${url.pathname}${query ? `?${query}` : ""}`;
}

// ---------------------------------------------------------------------------------------
// Phone: E.164 via libphonenumber-js (full "max" metadata). Requires an international
// number (with country code); no default country is assumed. Validity is syntactic only —
// it does not prove a number is assigned, active or reachable.
// ---------------------------------------------------------------------------------------
export function normalizePhone(raw: string): string | null {
  const input = raw.trim();
  if (input === "" || input.length > 64) return null;
  try {
    const phone = parsePhoneNumberWithError(input);
    return phone.isValid() ? phone.number : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------
// Text identifiers: Unicode NFKC, whitespace collapsed, case-folded. Applied twice so the
// result is a fixed point (case mapping can produce characters NFKC changes again).
// ---------------------------------------------------------------------------------------
function foldOnce(value: string): string {
  return value.normalize("NFKC").toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim();
}

function fold(value: string): string {
  let current = foldOnce(value);
  for (let i = 0; i < 3; i++) {
    const next = foldOnce(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Social accounts: case-insensitive handles; a leading "@" is not part of the identity. */
export function normalizeSocialAccount(raw: string): string | null {
  let value = fold(raw);
  for (let i = 0; i < 3 && value.startsWith("@"); i++) value = fold(value.replace(/^@+/, ""));
  return value === "" ? null : value;
}

/** Company names: case/whitespace/compatibility-form insensitive; punctuation kept. */
export function normalizeCompanyName(raw: string): string | null {
  const value = fold(raw);
  return value === "" ? null : value;
}

// ---------------------------------------------------------------------------------------
// Crypto wallets: case is only folded where the address format is case-insensitive.
// Base58 and other formats are case-sensitive and passed through exactly (trimmed).
// ---------------------------------------------------------------------------------------
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const BECH32_ADDRESS = /^(bc|tb|bcrt|ltc|tltc)1[02-9ac-hj-np-z]{6,87}$/i;

export function normalizeCryptoAddress(raw: string): NormalizationOutcome {
  const value = raw.replace(/\s+/g, "");
  if (value === "") return { normalizedValue: null, normalizationRule: NORMALIZATION_RULES.cryptoPassthrough };
  if (EVM_ADDRESS.test(value)) {
    return { normalizedValue: value.toLowerCase(), normalizationRule: NORMALIZATION_RULES.cryptoEvm };
  }
  // Bech32 is case-insensitive but must not be mixed-case.
  if (BECH32_ADDRESS.test(value) && (value === value.toLowerCase() || value === value.toUpperCase())) {
    return { normalizedValue: value.toLowerCase(), normalizationRule: NORMALIZATION_RULES.cryptoBech32 };
  }
  return { normalizedValue: value, normalizationRule: NORMALIZATION_RULES.cryptoPassthrough };
}

// ---------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------
/** Normalizes one indicator; always reports the rule applied or attempted. */
export function normalizeIndicatorDetailed(type: IndicatorType, rawValue: string): NormalizationOutcome {
  switch (type) {
    case "url":
      return { normalizedValue: normalizeUrl(rawValue), normalizationRule: NORMALIZATION_RULES.url };
    case "phone_number":
      return { normalizedValue: normalizePhone(rawValue), normalizationRule: NORMALIZATION_RULES.phone };
    case "social_media_account":
      return { normalizedValue: normalizeSocialAccount(rawValue), normalizationRule: NORMALIZATION_RULES.social };
    case "company_identity":
      return { normalizedValue: normalizeCompanyName(rawValue), normalizationRule: NORMALIZATION_RULES.company };
    case "crypto_wallet_address":
      return normalizeCryptoAddress(rawValue);
  }
}

/** Design interface: null when the value is unparseable/invalid. */
export function normalizeIndicator(type: IndicatorType, rawValue: string): NormalizationResult | null {
  const outcome = normalizeIndicatorDetailed(type, rawValue);
  return outcome.normalizedValue === null
    ? null
    : { normalizedValue: outcome.normalizedValue, normalizationRule: outcome.normalizationRule };
}

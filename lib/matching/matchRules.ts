// Pure matching rules (Task 7.1; Requirements 3.1, 3.2, 3.5, 3.6). No I/O.
//
//   exact_match      identical non-null normalized values of the same indicator type
//                    (score 1.0; records the normalization rule; no similarity algorithm)
//   similarity_lead  URL pairs that differ ONLY in top-level domain and/or subdomain
//                    (algorithm url_tld_subdomain_v1; score strictly between 0 and 1)
//
// A similarity lead is a potential lead for an Analyst, never a confirmation of fraud or
// identity, and never corroboration evidence.
import type { IndicatorType } from "@/lib/extraction/types";

export const URL_SIMILARITY_ALGORITHM = "url_tld_subdomain_v1";

/** Scores for url_tld_subdomain_v1 (documented, deterministic, symmetric). */
export const URL_SIMILARITY_SCORES = {
  tldOnly: 0.9, // e.g. novatrade-investments.net/portal ≈ novatrade-investments.org/portal
  subdomainOnly: 0.8, // e.g. www.novatrade.com/x ≈ app.novatrade.com/x
  tldAndSubdomain: 0.7,
} as const;

/** Multi-label public suffixes recognised without a full Public Suffix List. */
const TWO_LABEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au", "co.nz", "org.nz", "co.jp", "or.jp", "ne.jp",
  "com.br", "com.cn", "com.hk", "com.sg", "com.my", "com.tr", "com.mx", "com.ar",
  "co.in", "co.za", "co.kr", "co.id", "co.il", "com.ng", "com.pk", "com.ph",
]);

export interface ParsedHost {
  scheme: string;
  port: string;
  rest: string; // path + query of the canonical URL
  core: string; // registrable label, e.g. "novatrade-investments"
  suffix: string; // e.g. "net", "co.uk"
  subdomain: string; // e.g. "www", "" when none
}

/** Splits a canonical (normalized) URL into the parts compared by url_tld_subdomain_v1. */
export function parseUrlForSimilarity(normalizedUrl: string): ParsedHost | null {
  let url: URL;
  try {
    url = new URL(normalizedUrl);
  } catch {
    return null;
  }
  const host = url.hostname;
  if (host === "" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;

  const lastTwo = labels.slice(-2).join(".");
  const suffixLabels = labels.length >= 3 && TWO_LABEL_SUFFIXES.has(lastTwo) ? 2 : 1;
  const core = labels[labels.length - suffixLabels - 1];
  // Too short to be a meaningful identity, or not a plain LDH label (IDNs are punycode here).
  if (!core || !/^[a-z0-9-]{3,}$/.test(core)) return null;

  return {
    scheme: url.protocol,
    port: url.port,
    rest: `${url.pathname}${url.search}`,
    core,
    suffix: labels.slice(-suffixLabels).join("."),
    subdomain: labels.slice(0, labels.length - suffixLabels - 1).join("."),
  };
}

/**
 * url_tld_subdomain_v1: a lead only when scheme, port, path and query are identical, the
 * registrable label is identical, and the hosts differ in TLD and/or subdomain.
 * Returns a score in (0, 1), or null when the URLs are not similar in this sense.
 */
export function urlSimilarity(a: string, b: string): number | null {
  if (a === b) return null; // identical values are exact matches, never leads
  const pa = parseUrlForSimilarity(a);
  const pb = parseUrlForSimilarity(b);
  if (!pa || !pb) return null;
  if (pa.scheme !== pb.scheme || pa.port !== pb.port || pa.rest !== pb.rest || pa.core !== pb.core) return null;
  const suffixDiffers = pa.suffix !== pb.suffix;
  const subdomainDiffers = pa.subdomain !== pb.subdomain;
  if (suffixDiffers && subdomainDiffers) return URL_SIMILARITY_SCORES.tldAndSubdomain;
  if (suffixDiffers) return URL_SIMILARITY_SCORES.tldOnly;
  if (subdomainDiffers) return URL_SIMILARITY_SCORES.subdomainOnly;
  return null;
}

export interface MatchableIndicator {
  id: string;
  reportId: string;
  type: IndicatorType;
  normalizedValue: string | null;
}

export type PairClassification =
  | { type: "exact_match"; score: 1 }
  | { type: "similarity_lead"; score: number; algorithm: typeof URL_SIMILARITY_ALGORITHM }
  | null;

/** Classifies one indicator pair; symmetric in its arguments. */
export function classifyPair(a: MatchableIndicator, b: MatchableIndicator): PairClassification {
  if (a.reportId === b.reportId) return null; // never relate a report to itself
  if (a.type !== b.type) return null;
  if (a.normalizedValue === null || b.normalizedValue === null) return null;
  if (a.normalizedValue === b.normalizedValue) return { type: "exact_match", score: 1 };
  if (a.type === "url") {
    const score = urlSimilarity(a.normalizedValue, b.normalizedValue);
    if (score !== null) return { type: "similarity_lead", score, algorithm: URL_SIMILARITY_ALGORITHM };
  }
  return null;
}

export interface ProposedMatch {
  type: "exact_match" | "similarity_lead";
  score: number;
  algorithm: string | null;
  /** Canonical order: indicator A belongs to the lexicographically smaller report id. */
  a: MatchableIndicator;
  b: MatchableIndicator;
}

/** Canonical key of an unordered (report pair, indicator pair). */
export function pairKey(x: MatchableIndicator, y: MatchableIndicator): string {
  const [a, b] = x.reportId < y.reportId ? [x, y] : [y, x];
  return `${a.reportId}|${b.reportId}|${a.id}|${b.id}`;
}

/**
 * Proposes relationships between a report's indicators and candidate indicators of other
 * reports. Deterministic, symmetric, deduplicated by canonical pair key.
 */
export function proposeMatches(
  reportIndicators: MatchableIndicator[],
  candidates: MatchableIndicator[],
): ProposedMatch[] {
  const proposals = new Map<string, ProposedMatch>();
  for (const x of reportIndicators) {
    for (const y of candidates) {
      if (x.id === y.id) continue;
      const classification = classifyPair(x, y);
      if (!classification) continue;
      const key = pairKey(x, y);
      if (proposals.has(key)) continue;
      const [a, b] = x.reportId < y.reportId ? [x, y] : [y, x];
      proposals.set(key, {
        type: classification.type,
        score: classification.score,
        algorithm: classification.type === "similarity_lead" ? classification.algorithm : null,
        a,
        b,
      });
    }
  }
  return [...proposals.values()].sort((p, q) => (pairKey(p.a, p.b) < pairKey(q.a, q.b) ? -1 : 1));
}

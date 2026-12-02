// Citation validation and wording guardrails for investigation reports (Task 14;
// Requirements 7.3, 7.4, 10.1, 10.2). Pure.
//
// The AI summary must cite with [[report:<uuid>]] and [[indicator:<uuid>]] markers.
// Generation is blocked unless (Property 12):
//   - every requested source report is cited, and
//   - at least one SHARED indicator (an endpoint of a relationship between the selected
//     reports) is cited.
// Additional integrity rule: a marker naming anything that was not supplied to the model is
// a fabricated citation and also blocks generation (citations must point at real evidence).

export const CITATION_REGEX = /\[\[(report|indicator):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/gi;

export interface Citations {
  reports: string[];
  indicators: string[];
}

/** All citation markers in order of first appearance (deduplicated, lower-cased ids). */
export function extractCitations(text: string): Citations {
  const reports: string[] = [];
  const indicators: string[] = [];
  for (const match of text.matchAll(CITATION_REGEX)) {
    const id = match[2].toLowerCase();
    const list = match[1].toLowerCase() === "report" ? reports : indicators;
    if (!list.includes(id)) list.push(id);
  }
  return { reports, indicators };
}

export type CitationFailure = "no_citations" | "report_uncited" | "no_shared_indicator" | "unknown_citation";

export const CITATION_BLOCKED_MESSAGE =
  "Report generation blocked — the AI summary did not include citations to source indicators and reports. Please retry or narrow your selection.";

export class CitationValidationError extends Error {
  constructor(
    readonly reason: CitationFailure,
    readonly detail: string[] = [],
  ) {
    super(CITATION_BLOCKED_MESSAGE);
    this.name = "CitationValidationError";
  }
}

export function validateCitations(
  summary: string,
  scope: { reportIds: string[]; indicatorIds: string[]; sharedIndicatorIds: string[] },
): Citations {
  const cited = extractCitations(summary);
  if (cited.reports.length === 0 && cited.indicators.length === 0) throw new CitationValidationError("no_citations");
  const reports = new Set(scope.reportIds.map((id) => id.toLowerCase()));
  const indicators = new Set(scope.indicatorIds.map((id) => id.toLowerCase()));
  const unknown = [
    ...cited.reports.filter((id) => !reports.has(id)).map((id) => `report:${id}`),
    ...cited.indicators.filter((id) => !indicators.has(id)).map((id) => `indicator:${id}`),
  ];
  if (unknown.length > 0) throw new CitationValidationError("unknown_citation", unknown);
  const uncited = [...reports].filter((id) => !cited.reports.includes(id));
  if (uncited.length > 0) throw new CitationValidationError("report_uncited", uncited);
  const shared = new Set(scope.sharedIndicatorIds.map((id) => id.toLowerCase()));
  if (!cited.indicators.some((id) => shared.has(id))) throw new CitationValidationError("no_shared_indicator");
  return cited;
}

/** Mandatory disclaimer stored with every report (Requirement 10.2); system text, not AI text. */
export const INVESTIGATION_DISCLAIMER =
  "These findings are investigative leads, not legal determinations. No automated accusation of criminal activity is made: " +
  "exact matches show identical indicator values, similarity leads are unconfirmed, and relationships marked for review are not evidence. " +
  "Every statement requires Analyst verification against the cited evidence.";

/**
 * Wording guardrail (heuristic): accusations of guilt or overstated certainty block the
 * report. Matching is a lead-finding aid; it never confirms identity or criminality.
 */
const OVERREACH_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /\bguilty\b/i, label: "guilt" },
  { pattern: /\bconvicted\b/i, label: "conviction" },
  { pattern: /\b(?:is|are|was|were)\s+(?:a\s+|the\s+)?(?:criminals?|fraudsters?|scammers?|perpetrators?)\b/i, label: "labels a party a criminal" },
  { pattern: /\bcommitted\s+(?:the\s+|a\s+)?(?:fraud|crimes?|scams?)\b/i, label: "asserts a crime was committed by a party" },
  { pattern: /\bconfirmed\s+(?:match(?:es)?|connections?|links?|identit(?:y|ies)|perpetrators?)\b/i, label: "claims confirmation" },
  { pattern: /\b(?:proves?|proven)\b/i, label: "claims proof" },
];

export class GuardrailError extends Error {
  constructor(readonly findings: string[]) {
    super("Report generation blocked — the AI summary contained accusatory or overconfident wording. Please retry.");
    this.name = "GuardrailError";
  }
}

export function checkWording(text: string): void {
  const findings = OVERREACH_PATTERNS.filter((p) => p.pattern.test(text)).map((p) => p.label);
  if (findings.length > 0) throw new GuardrailError(findings);
}

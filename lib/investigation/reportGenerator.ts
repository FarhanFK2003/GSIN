// Investigation report generator (Task 14.1; design "Investigation Report Generator
// Interface"). Server-only. Produces a report only when the AI summary passes the
// citation rule (Property 12) and the wording guardrail; otherwise it throws and nothing
// may be persisted. The disclaimer is fixed system text (Requirement 10.2).
import "server-only";
import { checkWording, INVESTIGATION_DISCLAIMER, validateCitations } from "./citations";
import type { InvestigationContext } from "./investigationContext";
import type { SummaryProvider } from "./summaryProvider";

export interface GeneratedReport {
  title: string;
  summary: string;
  citedIndicators: string[];
  citedSourceReports: string[];
  disclaimer: string;
  modelId: string;
}

export class SummaryProviderError extends Error {
  constructor(
    message: string,
    readonly kind: string,
  ) {
    super(message);
    this.name = "SummaryProviderError";
  }
}

export async function generateInvestigationReport(
  input: { reportIds: string[]; context: InvestigationContext },
  provider: SummaryProvider,
): Promise<GeneratedReport> {
  const outcome = await provider.generateInvestigationSummary(input.context);
  if (!outcome.success) throw new SummaryProviderError(outcome.error, outcome.kind);
  const { title, summary } = outcome.data;

  // Citation coverage first (Property 12), then wording.
  const cited = validateCitations(summary, {
    reportIds: input.reportIds,
    indicatorIds: input.context.indicators.map((i) => i.id),
    sharedIndicatorIds: input.context.sharedIndicatorIds,
  });
  checkWording(`${title}\n${summary}`);

  return {
    title,
    summary,
    citedIndicators: cited.indicators,
    citedSourceReports: cited.reports,
    disclaimer: INVESTIGATION_DISCLAIMER,
    modelId: provider.modelId,
  };
}

import { describe, expect, it } from "vitest";
import { summarySegments, toMarkdown, type ReportView } from "./reportView";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, IA, IB, GONE] = [id(1), id(2), id(11), id(12), id(99)];

const view: ReportView = {
  report: {
    id: id(500),
    title: "Shared phone number",
    summary: `Both [[report:${A}]] and [[report:${B}]] list [[indicator:${IA}]]. <script>alert(1)</script> [[indicator:${GONE}]]`,
    disclaimer: "These findings are investigative leads, not legal determinations.",
    generatedAt: "2026-12-03T10:00:00Z",
    createdBy: "you",
    citedReportIds: [A, B],
    citedIndicatorIds: [IA, GONE],
  },
  sources: [
    { id: A, title: "NovaTrade Capital", createdAt: "2026-12-01T00:00:00Z" },
    { id: B, title: "Global Nova Investments", createdAt: "2026-12-02T00:00:00Z" },
  ],
  indicators: [{ id: IA, reportId: A, type: "phone_number", rawValue: "+1 202 555 0147", normalizedValue: "+12025550147", corroborationLevel: "corroborated", reviewStatus: "pending" }],
  relationships: [
    { id: "r1", reportAId: A, reportBId: B, indicatorAId: IA, indicatorBId: IB, type: "exact_match", sharedValue: "+12025550147", similarityScore: 1, reviewStatus: "active", corroborationLevel: "unverified" },
    { id: "r2", reportAId: A, reportBId: B, indicatorAId: IA, indicatorBId: IB, type: "similarity_lead", sharedValue: "https://x.net/", similarityScore: 0.9, reviewStatus: "active", corroborationLevel: "unverified" },
    { id: "r3", reportAId: A, reportBId: B, indicatorAId: IA, indicatorBId: IB, type: "exact_match", sharedValue: "acme", similarityScore: 1, reviewStatus: "needs_review", corroborationLevel: "unverified" },
  ],
};

describe("summarySegments", () => {
  it("splits text and citations; unresolved citations are kept and marked", () => {
    expect(summarySegments(view)).toEqual([
      { kind: "text", text: "Both " },
      { kind: "report", id: A, label: "NovaTrade Capital", resolved: true },
      { kind: "text", text: " and " },
      { kind: "report", id: B, label: "Global Nova Investments", resolved: true },
      { kind: "text", text: " list " },
      { kind: "indicator", id: IA, label: "+12025550147", resolved: true },
      { kind: "text", text: ". <script>alert(1)</script> " },
      { kind: "indicator", id: GONE, label: "unresolved indicator", resolved: false },
    ]);
  });
});

describe("toMarkdown", () => {
  const md = toMarkdown(view);
  it("starts with the title and the disclaimer", () => {
    expect(md.split("\n").slice(0, 3)).toEqual(["# Shared phone number", "", "> **Disclaimer.** These findings are investigative leads, not legal determinations."]);
  });
  it("replaces markers with numbered source / indicator references", () => {
    expect(md).toContain("Both [R1] and [R2] list [I1].");
    expect(md).toContain("[I?]");
    expect(md).toContain(`- [R1] NovaTrade Capital (${A})`);
    expect(md).toContain('- [I1] phone_number: +12025550147 — corroborated by independent evidence (automated) — from "NovaTrade Capital"');
  });
  it("states each relationship's current status: leads unconfirmed, needs_review not evidence", () => {
    expect(md).toContain("+12025550147 — EXACT MATCH of normalized values");
    expect(md).toContain("https://x.net/ — POTENTIAL LEAD — similar but not identical values (score 0.90); unconfirmed");
    expect(md).toContain("acme — NEEDS REVIEW — no longer satisfies its matching rule; not evidence");
  });
});

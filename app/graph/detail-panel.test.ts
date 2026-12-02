// Detail panel rendered to static markup (no DOM needed). The EvidenceViewer is replaced by
// a marker so the test can check exactly which evidence files are offered through the
// existing signed-URL flow.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildGraph } from "@/lib/graph/buildGraph";
import { E1, E2, R1, R2, VIEWER, evidenceRows, indicatorRows, relationshipRows, reportRows } from "@/lib/graph/graphFixtures";

vi.mock("@/app/_components/evidence-viewer", () => ({
  EvidenceViewer: (props: { evidenceFileId: string; fileName: string; mimeType: string }) =>
    createElement("span", { "data-evidence": props.evidenceFileId, "data-mime": props.mimeType }, `viewer:${props.fileName}`),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children: unknown; className?: string }) => createElement("a", { href: props.href }, props.children as never),
}));

const { DetailPanel } = await import("./detail-panel");

const graph = buildGraph({ viewerId: VIEWER, reports: reportRows, evidence: evidenceRows, indicators: indicatorRows, relationships: relationshipRows });
const render = (selection: Parameters<typeof DetailPanel>[0]["selection"]) => renderToStaticMarkup(createElement(DetailPanel, { graph, selection }));
const evidenceOffered = (html: string) => [...html.matchAll(/data-evidence="([^"]+)"/g)].map((m) => m[1]);

describe("DetailPanel", () => {
  it("prompts for a selection when nothing is selected", () => {
    expect(render(null)).toContain("Select a report, indicator or relationship");
  });

  it("similarity lead: prominent Potential Lead label, method, score, both sides and their evidence", () => {
    const html = render({ kind: "relationship", id: "rel-lead" });
    expect(html).toContain("Potential Lead — not a confirmed match.");
    expect(html).toContain("Similarity lead");
    expect(html).toContain("Similarity algorithm url_tld_subdomain_v1, score 0.70");
    expect(html).toContain("https://www.novatrade-capital.net/invest");
    expect(html).toContain(`href="/reports/${R1}"`);
    expect(html).toContain(`href="/reports/${R2}"`);
    expect(evidenceOffered(html)).toEqual([E1, E2]);
    expect(html).not.toContain("Exact match");
  });

  it("exact match: no lead label, rule-based method, shared value, provenance and evidence links", () => {
    const html = render({ kind: "relationship", id: "rel-exact" });
    expect(html).not.toContain("Potential Lead");
    expect(html).toContain("Exact match");
    expect(html).toContain("Identical normalized values (rule url_canonicalization_v1)");
    expect(html).toContain("https://novatrade-capital.com/invest");
    expect(html).toMatch(/Discovered: <\/span><span[^>]*>12\/1\/2026/);
    expect(evidenceOffered(html)).toEqual([E1, E2]);
  });

  it("needs_review relationship is explicitly not counted as evidence; disputed / invalidated sides are marked", () => {
    const html = render({ kind: "relationship", id: "rel-review" });
    expect(html).toContain("Needs review — this relationship no longer satisfies its matching rule and is not counted as evidence.");
    expect(html).toContain("Disputed by an Analyst.");
    expect(html).toContain("Invalidated by an Analyst.");
    expect(html).toContain("Disputed by an Analyst"); // relationship corroboration level label
    expect(html).toContain("manual entry (no evidence file)");
    expect(evidenceOffered(html)).toEqual([]);
  });

  it("indicator: corroboration level, provenance, source report and its evidence file", () => {
    const html = render({ kind: "indicator", id: "i1" });
    expect(html).toContain("Corroborated (automated: independent evidence)");
    expect(html).toContain("AI (model-x)");
    expect(html).toContain(`href="/reports/${R1}"`);
    expect(evidenceOffered(html)).toEqual([E1]);
  });

  it("flagged indicator is marked", () => {
    expect(render({ kind: "indicator", id: "i3" })).toContain("Flagged for review.");
  });

  it("report: author, statuses and every evidence file via the signed-URL viewer", () => {
    const html = render({ kind: "report", id: R2 });
    expect(html).toContain("Crypto platform");
    expect(html).toContain("by analyst 22222222");
    expect(evidenceOffered(html)).toEqual([E2]);
    expect(html).toContain('data-mime="image/png"');
    expect(render({ kind: "report", id: R1 })).toContain("by you");
  });

  it("never renders storage paths or URLs to storage", () => {
    for (const selection of [
      { kind: "report", id: R1 },
      { kind: "report", id: R2 },
      { kind: "relationship", id: "rel-lead" },
      { kind: "indicator", id: "i2" },
    ] as const) {
      const html = render(selection);
      expect(html).not.toMatch(/storage|supabase\.co|token=|\/sign\//i);
    }
  });

  it("an item that disappeared after a refresh is reported, not crashed on", () => {
    expect(render({ kind: "relationship", id: "gone" })).toContain("no longer available");
  });
});

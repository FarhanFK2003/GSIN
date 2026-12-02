// Task 12 — MVP Core checkpoint: the seeded chain in one session, in-process.
//
//   seed (runSeed) → sign in as a seed Analyst → /graph data (loadGraphData, RLS client)
//   → Cytoscape graph (≥ 3 reports, exact + lead edges) → click the exact_match edge and the
//   similarity_lead edge (selection kept across re-layout) → detail panel (shared indicator,
//   source reports, evidence, "Potential Lead" label) → open evidence through the real
//   getEvidenceSignedUrl Server Action (getUser → RLS lookup → signed URL).
//
// Supabase is the in-memory stand-in (test-utils/memorySupabase.ts); the database rules are
// proven separately on PostgreSQL (supabase/verify/task9_backend_chain.sql,
// task11_seed.sql). A browser run against a real Supabase project is still required for the
// literal Task 12 steps (sign-in UI, rendering, Storage) — see design.md.
import cytoscape from "cytoscape";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { GraphData } from "@/lib/graph/buildGraph";
import { memorySupabase } from "@/test-utils/memorySupabase";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children: unknown }) => createElement("a", { href: props.href }, props.children as never),
}));
// The panel's viewer button is replaced by a marker; the real Server Action it calls is
// exercised directly below.
vi.mock("@/app/_components/evidence-viewer", () => ({
  EvidenceViewer: (props: { evidenceFileId: string; fileName: string }) =>
    createElement("span", { "data-evidence": props.evidenceFileId }, props.fileName),
}));

const db = memorySupabase();
const session = { user: null as { id: string; email: string } | null };

// Signed-in Analyst's SSR client: getUser + RLS-readable tables (all Analysts may read
// shared intelligence; the stand-in returns every row, as the read policies do).
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: session.user }, error: null }) },
    from: (table: string) => db.client.from(table),
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn(() => db.client) }));

const { runSeed } = await import("@/lib/seed/runSeed");
const { SEED_ANALYSTS } = await import("@/lib/seed/seedPlan");
const { loadGraphData } = await import("@/lib/graph/graphData");
const { GRAPH_STYLE, layoutOptions, relayout, selectElement, toElements } = await import("@/lib/graph/cyGraph");
const { DetailPanel } = await import("@/app/graph/detail-panel");
const { getEvidenceSignedUrl } = await import("@/app/evidence/actions");

let graph: GraphData;
let seedOk = false;

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const result = await runSeed(db.client, { analystPassword: "checkpoint-password-123", now: () => new Date("2026-12-03T09:00:00Z") });
  seedOk = result.relationships.ok && result.drift.length === 0;
  const analyst = db.users.find((u) => u.email === SEED_ANALYSTS[1].email)!;
  session.user = { id: analyst.id, email: analyst.email };
  graph = await loadGraphData(db.client, analyst.id);
});

const reportTitle = (id: string) => graph.reports.find((r) => r.id === id)!.title;

describe("MVP Core chain on seeded data", () => {
  it("1–2. the seed loaded and verified its seven relationships; a seed Analyst is signed in", () => {
    expect(seedOk).toBe(true);
    expect(session.user?.email).toBe("analyst.two@gsin-seed.example");
  });

  it("3–4. the graph has ≥ 3 report nodes, ≥ 1 exact_match edge and ≥ 1 similarity_lead edge", () => {
    const cy = cytoscape({ headless: true, styleEnabled: true, elements: toElements(graph), style: GRAPH_STYLE, layout: layoutOptions("cose") });
    expect(cy.nodes(".report").length).toBeGreaterThanOrEqual(3);
    expect(cy.edges(".relationship.exact").length).toBe(6);
    expect(cy.edges(".relationship.lead").length).toBe(1);
    expect(cy.nodes(".indicator").length).toBe(15);
    expect(cy.edges(".relationship.exact").first().style("line-style")).toBe("solid");
    expect(cy.edges(".relationship.lead").first().style("line-style")).toBe("dashed");
  });

  it("5. clicking an exact_match edge shows the shared indicator, both source reports and their evidence", async () => {
    const cy = cytoscape({ headless: true, styleEnabled: true, elements: toElements(graph), style: GRAPH_STYLE, layout: layoutOptions("cose") });
    const phone = graph.relationships.find((r) => r.type === "exact_match" && r.sharedNormalizedValue === "+12025550147")!;
    expect(selectElement(cy, `rel:${phone.id}`)).toBe(true);
    await relayout(cy, "concentric");
    expect(cy.$(":selected").id()).toBe(`rel:${phone.id}`); // selection survives re-layout

    const html = renderToStaticMarkup(createElement(DetailPanel, { graph, selection: { kind: "relationship", id: phone.id } }));
    expect(html).toContain("Exact match");
    expect(html).toContain("+12025550147");
    expect(html).toContain(`href="/reports/${phone.reportAId}"`);
    expect(html).toContain(`href="/reports/${phone.reportBId}"`);
    expect([reportTitle(phone.reportAId), reportTitle(phone.reportBId)].sort()).toEqual(["Global Nova Investments", "NovaTrade Capital"]);
    const evidence = [...html.matchAll(/data-evidence="([^"]+)"/g)].map((m) => m[1]);
    expect(evidence).toHaveLength(2);
    expect(html).not.toContain("Potential Lead");
    expect(html).toContain("Corroborated (automated: independent evidence)"); // A~C: independent sources
  });

  it("6. clicking the similarity_lead edge reads \"Potential Lead\", never confirmed", () => {
    const lead = graph.relationships.find((r) => r.type === "similarity_lead")!;
    const html = renderToStaticMarkup(createElement(DetailPanel, { graph, selection: { kind: "relationship", id: lead.id } }));
    expect(html).toContain("Potential Lead — not a confirmed match.");
    expect(html).toContain("Similarity algorithm url_tld_subdomain_v1, score 0.90");
    expect(html).not.toMatch(/Confirmed|Exact match/);
    expect(html).toContain("novatrade-investments.net/portal");
    expect(html).toContain("novatrade-investments.org/portal");
  });

  it("7. opening evidence issues a short-lived signed URL for exactly that seed file", async () => {
    const lead = graph.relationships.find((r) => r.type === "similarity_lead")!;
    const indicator = graph.indicators.find((i) => i.id === lead.indicatorBId)!;
    const file = db.tables.evidence_files.find((e) => e.id === indicator.evidenceFileId)!;

    const result = await getEvidenceSignedUrl(indicator.evidenceFileId);
    expect(result).toMatchObject({ ok: true });
    expect(db.log.signedUrls.at(-1)).toEqual({ bucket: "evidence", path: file.storage_path, expiresIn: 60 });
    expect(new TextDecoder().decode(db.objects.get(file.storage_path as string))).toContain("GSIN seed data");
  });

  it("evidence stays protected: signed out → no URL; unknown file → not found", async () => {
    const saved = session.user;
    session.user = null;
    expect(await getEvidenceSignedUrl(graph.evidence[0].id)).toEqual({ ok: false, error: "Your session has expired. Sign in again." });
    session.user = saved;
    expect(await getEvidenceSignedUrl("00000000-0000-4000-8000-00000000dead")).toEqual({ ok: false, error: "Evidence file not found." });
  });

  it("the graph data carries no storage paths or evidence text", () => {
    const json = JSON.stringify(graph);
    for (const file of db.tables.evidence_files) expect(json).not.toContain(String(file.storage_path));
    expect(json).not.toContain("GSIN seed data");
  });
});

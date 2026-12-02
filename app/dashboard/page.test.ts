// /dashboard rendered from the real seed output (in-memory Supabase stand-in): the three
// sections, links into report pages and the graph, lead labelling, related groups, and
// the authentication boundary.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase } from "@/test-utils/memorySupabase";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children: unknown }) => createElement("a", { href: props.href }, props.children as never),
}));
vi.mock("@/app/_components/app-header", () => ({ AppHeader: () => createElement("header", null, "header") }));
// The selection component navigates to the generated report (app router not mounted in a static render).
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const db = memorySupabase();
const state = { user: null as { id: string; email: string } | null, adminCreated: 0, failing: false };

class RedirectSignal extends Error {}
vi.mock("@/lib/supabase/requireAnalyst", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireAnalystForPage: vi.fn(async (path: string) => {
    if (!state.user) throw new RedirectSignal(`redirect:/auth/sign-in?next=${path}`);
    return {
      user: state.user,
      supabase: state.failing
        ? { from: () => ({ select: () => ({ order: () => ({ limit: async () => ({ data: null, error: { message: "down" } }) }) }) }) }
        : db.client,
    };
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    state.adminCreated++;
    throw new Error("the dashboard must not use the service-role client");
  }),
}));

const { runSeed } = await import("@/lib/seed/runSeed");
const { default: DashboardPage } = await import("./page");

let analyst: { id: string; email: string };

beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const seeded = await runSeed(db.client, { analystPassword: "dashboard-password-1", now: () => new Date("2026-12-03T09:00:00Z") });
  expect(seeded.relationships.ok).toBe(true);
  const user = db.users.find((u) => u.email === "analyst.one@gsin-seed.example")!;
  analyst = { id: user.id, email: user.email };
});

beforeEach(() => {
  state.user = analyst;
  state.failing = false;
  state.adminCreated = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const render = async () => renderToStaticMarkup(await DashboardPage());
const reportId = (key: string) => db.tables.scam_reports.find((r) => r.seed_key === key)!.id as string;

describe("/dashboard", () => {
  it("redirects unauthenticated visitors before any data access", async () => {
    state.user = null;
    await expect(DashboardPage()).rejects.toThrow("redirect:/auth/sign-in?next=/dashboard");
  });

  it("lists every report with links to the report pages and their connection counts", async () => {
    const html = await render();
    expect(html).toContain("Scam reports (3)");
    for (const key of ["seed:report:A", "seed:report:B", "seed:report:C"]) expect(html).toContain(`href="/reports/${reportId(key)}"`);
    expect(html).toContain("NovaTrade Capital");
    expect(html).toContain("Global Nova Investments");
    expect(html).toContain(">you<"); // analyst one authored A and B
    expect(state.adminCreated).toBe(0);
  });

  it("shows recently discovered relationships with the lead labelled as a potential lead, and links into the graph", async () => {
    const html = await render();
    expect(html).toContain("Recently discovered relationships");
    expect((html.match(/>Exact match</g) ?? []).length).toBe(6);
    expect(html).toContain("Potential lead (0.90) — not a confirmed match");
    expect(html).toContain("https://novatrade-investments.net/portal");
    expect(html).toContain('href="/graph"');
  });

  it("groups indicators by corroboration level with counts", async () => {
    const html = await render();
    expect(html).toContain("Corroborated (automated: independent evidence) <span class=\"text-slate-400\">(5)</span>");
    expect(html).toContain("Unverified <span class=\"text-slate-400\">(10)</span>");
    expect(html).toContain("Disputed by an Analyst <span class=\"text-slate-400\">(0)</span>");
    expect(html).toContain("+12025550147");
  });

  it("offers the related reports as one selectable group and starts with Generate disabled", async () => {
    const html = await render();
    expect(html).toContain("Select group 1 (3 reports)");
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>Generate investigation report<\/button>/);
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(3);
  });

  it("shows an error instead of partial data when loading fails", async () => {
    state.failing = true;
    const html = await render();
    expect(html).toContain("The dashboard could not be loaded");
    expect(html).not.toContain("Scam reports (");
  });
});

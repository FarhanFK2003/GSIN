// /investigations/[id] page and its download route: authentication, RLS read, not found,
// safe rendering of the AI text, disclaimer, sources, cited indicators and status labels.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children: unknown }) => createElement("a", { href: props.href }, props.children as never),
}));
vi.mock("@/app/_components/app-header", () => ({ AppHeader: () => createElement("header", null, "header") }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [REPORT, A, B, IA, IB] = [id(500), id(1), id(2), id(11), id(12)];

const tables: Record<string, Record<string, unknown>[]> = {
  investigation_reports: [
    {
      id: REPORT,
      created_by_analyst_id: "u2",
      title: "Shared phone number",
      summary_text: `Both [[report:${A}]] and [[report:${B}]] list [[indicator:${IA}]]. <img src=x onerror=alert(1)>`,
      cited_indicator_ids: [IA],
      cited_report_ids: [A, B],
      disclaimer: "These findings are investigative leads, not legal determinations. No automated accusation of criminal activity is made.",
      generated_at: "2026-12-03T10:00:00Z",
    },
  ],
  investigation_report_sources: [
    { investigation_report_id: REPORT, scam_report_id: A },
    { investigation_report_id: REPORT, scam_report_id: B },
  ],
  scam_reports: [
    { id: A, title: "NovaTrade Capital", created_at: "2026-12-01T00:00:00Z" },
    { id: B, title: "Global Nova Investments", created_at: "2026-12-02T00:00:00Z" },
  ],
  indicators: [{ id: IA, report_id: A, indicator_type: "phone_number", raw_value: "+1 202 555 0147", normalized_value: "+12025550147", corroboration_level: "corroborated", review_status: "pending" }],
  relationships: [
    { id: "r1", report_a_id: A, report_b_id: B, indicator_a_id: IA, indicator_b_id: IB, relationship_type: "exact_match", shared_normalized_value: "+12025550147", similarity_score: 1, review_status: "active", corroboration_level: "unverified" },
    { id: "r2", report_a_id: A, report_b_id: B, indicator_a_id: IA, indicator_b_id: IB, relationship_type: "similarity_lead", shared_normalized_value: "https://novatrade.net/", similarity_score: 0.9, review_status: "active", corroboration_level: "unverified" },
    { id: "r3", report_a_id: A, report_b_id: B, indicator_a_id: IA, indicator_b_id: IB, relationship_type: "exact_match", shared_normalized_value: "acme", similarity_score: 1, review_status: "needs_review", corroboration_level: "unverified" },
  ],
};

const state = { user: { id: "u1", email: "a@example.test" } as { id: string; email: string } | null, failing: false, adminCreated: 0 };

function rlsClient() {
  return {
    from: (table: string) => ({
      select: () => {
        const filters: [string, string, unknown][] = [];
        const run = () => {
          if (state.failing) return { data: null, error: { message: "down" } };
          const rows = (tables[table] ?? []).filter((row) =>
            filters.every(([op, col, v]) => (op === "eq" ? row[col] === v : (v as unknown[]).includes(row[col]))),
          );
          return { data: rows, error: null };
        };
        const chain = {
          eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), chain),
          in: (c: string, v: unknown) => (filters.push(["in", c, v]), chain),
          limit: () => chain,
          maybeSingle: async () => {
            const r = run();
            return { data: r.data?.[0] ?? null, error: r.error };
          },
          then: <R>(resolve: (v: unknown) => R) => Promise.resolve(run()).then(resolve),
        };
        return chain;
      },
    }),
  };
}

class RedirectSignal extends Error {}
vi.mock("@/lib/supabase/requireAnalyst", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/supabase/requireAnalyst")>();
  return {
    ...original,
    requireAnalystForPage: vi.fn(async (path: string) => {
      if (!state.user) throw new RedirectSignal(`redirect:/auth/sign-in?next=${path}`);
      return { user: state.user, supabase: rlsClient() };
    }),
    requireAnalyst: vi.fn(async () => {
      if (!state.user) throw new original.UnauthorizedError();
      return { user: state.user, supabase: rlsClient() };
    }),
  };
});
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    state.adminCreated++;
    throw new Error("viewing a report must not use the service-role client");
  }),
}));

const { default: Page } = await import("./page");
const { GET } = await import("./download/route");

const render = async (reportId = REPORT) => renderToStaticMarkup(await Page({ params: Promise.resolve({ id: reportId }) }));

beforeEach(() => {
  state.user = { id: "u1", email: "a@example.test" };
  state.failing = false;
  state.adminCreated = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/investigations/[id]", () => {
  it("redirects unauthenticated visitors", async () => {
    state.user = null;
    await expect(Page({ params: Promise.resolve({ id: REPORT }) })).rejects.toThrow(`redirect:/auth/sign-in?next=/investigations/${REPORT}`);
  });

  it("not found for unknown ids and invalid ids", async () => {
    await expect(render(id(404))).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
    await expect(render("not-a-uuid")).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  });

  it("shows the disclaimer, summary with resolved citations, sources, download and back links", async () => {
    const html = await render();
    expect(html).toContain("These findings are investigative leads, not legal determinations.");
    expect(html.indexOf("Disclaimer.")).toBeLessThan(html.indexOf("Summary (AI-generated, cited)"));
    expect(html).toContain(`href="/reports/${A}"`);
    expect(html).toContain(`href="/reports/${B}"`);
    expect(html).toContain(`href="/investigations/${REPORT}/download"`);
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain("by analyst u2");
    expect(html).toContain("+12025550147");
    expect(state.adminCreated).toBe(0);
  });

  it("renders the AI text as text, never as HTML", async () => {
    const html = await render();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("labels leads as unconfirmed and needs_review relationships as not evidence", async () => {
    const html = await render();
    expect(html).toContain("POTENTIAL LEAD — similar but not identical values (score 0.90); unconfirmed");
    expect(html).toContain("NEEDS REVIEW — no longer satisfies its matching rule; not evidence");
    expect(html).toContain("corroborated by independent evidence (automated)");
  });

  it("shows an error when loading fails", async () => {
    state.failing = true;
    expect(await render()).toContain("The investigation report could not be loaded");
  });
});

describe("GET /investigations/[id]/download", () => {
  const get = (reportId = REPORT) => GET(new Request(`http://localhost/investigations/${reportId}/download`), { params: Promise.resolve({ id: reportId }) });

  it("returns a Markdown attachment with the disclaimer first", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename="investigation-${REPORT.slice(0, 8)}.md"`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text.startsWith("# Shared phone number\n\n> **Disclaimer.** These findings are investigative leads")).toBe(true);
    expect(text).toContain("Both [R1] and [R2] list [I1].");
  });

  it("401 without a session, 404 for unknown or invalid ids, 500 on load failure", async () => {
    state.user = null;
    expect((await get()).status).toBe(401);
    state.user = { id: "u1", email: "a@example.test" };
    expect((await get(id(404))).status).toBe(404);
    expect((await get("x")).status).toBe(404);
    state.failing = true;
    expect((await get()).status).toBe(500);
  });
});

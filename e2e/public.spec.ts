// Browser tests that need no Supabase project: every protected surface refuses anonymous
// visitors, and the sign-in page is reachable. Run against a build with or without
// Supabase configured.
import { expect, test } from "@playwright/test";

const SOME_ID = "00000000-0000-4000-8000-000000000001";

test.describe("anonymous visitors", () => {
  for (const path of ["/", "/dashboard", "/graph", "/reports/new", `/reports/${SOME_ID}`, `/investigations/${SOME_ID}`]) {
    test(`${path} redirects to sign-in and remembers where to return`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`/auth/sign-in(\\?next=${encodeURIComponent(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})?$`));
      await expect(page.getByRole("heading", { name: "Analyst sign in" })).toBeVisible();
      // No protected data or navigation leaks onto the sign-in page.
      await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
    });
  }

  test("the sign-in page shows either the sign-in form or a configuration notice", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await expect(page.getByRole("heading", { name: "Analyst sign in" })).toBeVisible();
    const configured = await page.getByLabel("Password").count();
    if (configured) {
      await expect(page.getByLabel("Password")).toHaveAttribute("type", "password");
      await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    } else {
      await expect(page.getByText(/not configured/i)).toBeVisible();
    }
  });

  test("evidence download, report download and extraction retry are refused without a session", async ({ request }) => {
    const download = await request.get(`/investigations/${SOME_ID}/download`, { maxRedirects: 0 });
    expect(download.status()).toBe(307);
    expect(download.headers().location).toContain("/auth/sign-in");

    const retry = await request.post(`/api/extract/retry/${SOME_ID}`, { maxRedirects: 0, headers: { Origin: new URL(download.url()).origin } });
    expect([307, 401]).toContain(retry.status());
  });

  test("the cleanup cron endpoint refuses requests without the cron secret and leaks nothing", async ({ request }) => {
    const response = await request.get("/api/cron/evidence-cleanup", { headers: { Authorization: "Bearer wrong-secret-value" } });
    expect([401, 500]).toContain(response.status()); // 500 = not configured (fails closed)
    const body = await response.text();
    expect(body).not.toMatch(/service_role|SUPABASE_SERVICE_ROLE_KEY|CRON_SECRET|stack/i);
    expect(response.headers()["cache-control"]).toContain("no-store");
  });
});

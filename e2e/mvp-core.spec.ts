// Task 15.2 — MVP Core chain on the seeded Supabase project (`npm run seed`), in a real
// browser: sign in → graph (≥ 3 reports, ≥ 1 exact, ≥ 1 similarity edge) → exact edge shows
// the shared indicator and evidence links → similarity edge reads "Potential Lead" → the
// evidence link opens through a short-lived signed URL. Plus dashboard selection,
// investigation report generation (only with E2E_AI=1) and authorization checks.
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { credentials, SEEDED_REASON, signIn, UUID } from "./helpers";

test.describe("MVP Core chain (seeded)", () => {
  test.skip(!credentials.analyst, SEEDED_REASON);

  test("graph → exact edge → similarity edge → evidence through a signed URL", async ({ page }) => {
    await signIn(page, credentials.analyst!, "/graph");

    const counts = page.getByText(/\d+ reports · \d+ indicators · \d+ relationships/);
    await expect(counts).toBeVisible();
    const [reports, , relationships] = ((await counts.textContent()) ?? "").match(/\d+/g)!.map(Number);
    expect(reports).toBeGreaterThanOrEqual(3);
    expect(relationships).toBeGreaterThanOrEqual(2);
    await expect(page.locator('[role="application"] canvas').first()).toBeVisible();

    await page.getByText(/Relationships list \(\d+\)/).click();
    const exactEdges = page.getByRole("button", { name: /^Exact match · / });
    const leadEdges = page.getByRole("button", { name: /^Potential lead · / });
    expect(await exactEdges.count()).toBeGreaterThanOrEqual(1);
    expect(await leadEdges.count()).toBeGreaterThanOrEqual(1);

    // Exact match: the seeded A↔C phone number. Anchored to that report pair because other
    // reports in the project may share the value; the pair order follows the report ids.
    await page
      .getByRole("button", {
        name: /^Exact match · \+12025550147 · (Global Nova Investments ↔ NovaTrade Capital|NovaTrade Capital ↔ Global Nova Investments)$/,
      })
      .click();
    const panel = page.getByRole("complementary", { name: "Details" });
    await expect(panel.getByRole("heading", { name: "Exact match" })).toBeVisible();
    await expect(panel).toContainText("+12025550147");
    await expect(panel.getByRole("link", { name: "NovaTrade Capital" }).first()).toHaveAttribute("href", new RegExp(`/reports/${UUID}$`));
    await expect(panel.getByRole("link", { name: "Global Nova Investments" }).first()).toBeVisible();
    await expect(panel.getByRole("button", { name: "View evidence" })).toHaveCount(2);
    await expect(panel).not.toContainText("Potential Lead");

    // Similarity lead: clearly labelled, never presented as a confirmed match.
    await page.getByRole("button", { name: /^Potential lead · / }).first().click();
    await expect(panel.getByRole("note").filter({ hasText: "Potential Lead — not a confirmed match." })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Similarity lead" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Exact match" })).toHaveCount(0);

    // Evidence opens through a fresh, short-lived signed URL (never a public URL).
    await panel.getByRole("button", { name: "View evidence" }).first().click();
    const link = panel.getByRole("link", { name: /^Open evidence-.*\(link expires in 60 s\)$/ });
    await expect(link).toBeVisible();
    const href = (await link.getAttribute("href"))!;
    expect(href).toMatch(/\/storage\/v1\/object\/sign\/evidence\/.+\?token=/);
    const evidence = await page.request.get(href);
    expect(evidence.status()).toBe(200);
    expect(await evidence.text()).toContain("GSIN seed data");
  });

  test("dashboard lists the seeded reports and offers the related group for an investigation report", async ({ page }) => {
    await signIn(page, credentials.analyst!, "/dashboard");
    await expect(page.getByRole("heading", { name: "Investigation dashboard" })).toBeVisible();
    for (const title of ["NovaTrade Capital", "NovaTrade Investments", "Global Nova Investments"]) {
      await expect(page.getByRole("link", { name: title, exact: true }).first()).toBeVisible();
    }
    await expect(page.getByText(/Potential lead \(0\.90\) — not a confirmed match/)).toBeVisible();
    const generate = page.getByRole("button", { name: "Generate investigation report" });
    await expect(generate).toBeDisabled();
    await page.getByRole("button", { name: /^Select group \d+ \(\d+ reports\)$/ }).first().click();
    await expect(generate).toBeEnabled();
  });

  test("generate, view and download a cited investigation report", async ({ page }) => {
    test.skip(!credentials.ai, "makes a real AI call: set E2E_AI=1 and configure SUMMARY_PROVIDER / SUMMARY_MODEL / AI_API_KEY for the app under test");
    test.setTimeout(150_000);
    await signIn(page, credentials.analyst!, "/dashboard");
    await page.getByRole("button", { name: /^Select group \d+ \(\d+ reports\)$/ }).first().click();
    await page.getByRole("button", { name: "Generate investigation report" }).click();
    await expect(page).toHaveURL(new RegExp(`/investigations/${UUID}$`), { timeout: 120_000 });

    await expect(page.getByRole("note").filter({ hasText: "investigative leads, not legal determinations" })).toBeVisible();
    const summary = page.getByRole("region", { name: "Summary (AI-generated, cited)" });
    await expect(summary.getByRole("link").first()).toHaveAttribute("href", new RegExp(`/reports/${UUID}$`));
    await expect(page.getByText(/POTENTIAL LEAD — .*unconfirmed/).first()).toBeVisible();

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download (Markdown)" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^investigation-[0-9a-f]{8}\.md$/);
    const markdown = await readFile((await download.path())!, "utf8");
    expect(markdown).toMatch(/^# .+\n\n> \*\*Disclaimer\.\*\* These findings are investigative leads, not legal determinations\./);
    expect(markdown).toMatch(/\[R1\]/);
  });

  test("a wrong password is rejected and protected pages stay protected", async ({ page }) => {
    await page.goto("/auth/sign-in?next=/graph");
    await page.getByLabel("Email").fill(credentials.analyst!.email);
    await page.getByLabel("Password").fill("definitely-not-the-password-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    await page.goto("/graph");
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  });

  test("another Analyst can read a seeded report but gets no owner controls", async ({ page }) => {
    test.skip(!credentials.analyst2, "requires E2E_ANALYST2_EMAIL / E2E_ANALYST2_PASSWORD (the second seed Analyst)");
    await signIn(page, credentials.analyst2!, "/dashboard");
    await page.getByRole("link", { name: "NovaTrade Capital", exact: true }).first().click(); // authored by Analyst One
    await expect(page).toHaveURL(new RegExp(`/reports/${UUID}$`));
    await expect(page.getByRole("heading", { name: /^Indicators \(\d+\)$/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /AI extraction/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Add indicator manually" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Retry matching" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "View evidence" }).first()).toBeVisible(); // reading evidence is allowed
  });
});

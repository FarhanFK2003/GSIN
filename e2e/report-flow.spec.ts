// Report submission → direct-to-Storage evidence upload → server verification → manual
// indicator → evidence viewing through a signed URL, in a real browser against a
// configured Supabase project. Creates a uniquely named report each run (no shared values
// with the seed, so it creates no relationships). If the app under test has
// EXTRACTION_* configured, submission triggers a real AI extraction run — run it without
// AI configuration unless that is intended.
import { expect, test } from "@playwright/test";
import { credentials, SEEDED_REASON, signIn, UUID } from "./helpers";

test.describe("report submission and evidence (configured Supabase)", () => {
  test.skip(!credentials.analyst, SEEDED_REASON);

  test("submit a report with a text file, add a manual indicator, open the evidence", async ({ page }) => {
    test.setTimeout(120_000);
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await signIn(page, credentials.analyst!, "/reports/new");

    await page.getByLabel(/^Title/).fill(`E2E report ${run}`);
    await page.getByLabel(/^Description/).fill(`Fictional end-to-end test report ${run}. No real victim or suspect.`);
    await page.locator('input[type="file"]').setInputFiles({
      name: `e2e-evidence-${run}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from(`[Fictional E2E evidence ${run}]\nVisit https://e2e-${run}.example/offer\n`),
    });
    await page.getByRole("button", { name: "Submit report" }).click();
    await expect(page).toHaveURL(new RegExp(`/reports/${UUID}$`), { timeout: 90_000 });

    await expect(page.getByRole("heading", { name: `E2E report ${run}` })).toBeVisible();
    // The file name also appears as an option in the manual-indicator "Source" select, so the
    // assertions are scoped to the uploaded file's entry in the evidence list.
    const evidenceItem = page.getByRole("listitem").filter({ hasText: `e2e-evidence-${run}.txt` });
    await expect(evidenceItem).toBeVisible();
    await expect(evidenceItem.getByText("Text extracted")).toBeVisible();

    await page.getByRole("button", { name: "View evidence" }).first().click();
    const link = page.getByRole("link", { name: new RegExp(`^Open e2e-evidence-${run}\\.txt`) });
    await expect(link).toBeVisible();
    const evidence = await page.request.get((await link.getAttribute("href"))!);
    expect(evidence.status()).toBe(200);
    expect(await evidence.text()).toContain(`Fictional E2E evidence ${run}`);

    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add indicator" }) });
    await form.locator("select").first().selectOption("url");
    await form.locator('input:not([type="hidden"])').first().fill(`HTTPS://E2E-${run}.example/Offer?utm_source=test`);
    await form.getByRole("button", { name: "Add indicator" }).click();
    await expect(page.getByText(`https://e2e-${run}.example/Offer`).first()).toBeVisible({ timeout: 30_000 });
  });
});

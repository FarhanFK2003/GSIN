// Shared E2E helpers. Credentials come only from the environment and are never logged.
import { expect, type Page } from "@playwright/test";

export const credentials = {
  analyst: process.env.E2E_ANALYST_EMAIL && process.env.E2E_ANALYST_PASSWORD
    ? { email: process.env.E2E_ANALYST_EMAIL, password: process.env.E2E_ANALYST_PASSWORD }
    : null,
  analyst2: process.env.E2E_ANALYST2_EMAIL && process.env.E2E_ANALYST2_PASSWORD
    ? { email: process.env.E2E_ANALYST2_EMAIL, password: process.env.E2E_ANALYST2_PASSWORD }
    : null,
  ai: process.env.E2E_AI === "1",
};

export const SEEDED_REASON =
  "requires an app configured for a seeded Supabase project and E2E_ANALYST_EMAIL / E2E_ANALYST_PASSWORD (see e2e/README.md)";

/** Signs in through the real form and waits until the app has navigated to `next`. */
export async function signIn(page: Page, user: { email: string; password: string }, next = "/") {
  await page.goto(`/auth/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`${next.replace(/[/?]/g, "\\$&")}$`), { timeout: 30_000 });
}

export const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

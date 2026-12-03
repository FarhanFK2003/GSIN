import { defineConfig, devices } from "@playwright/test";

// Task 15.2 — browser tests. Two projects:
//   public  — no Supabase needed: protected-route redirects, sign-in page, unauthenticated
//             API / download / cron responses. Runs against any build of the app.
//   seeded  — needs the app configured for a Supabase project seeded with `npm run seed`
//             and the seed Analysts' credentials in E2E_ANALYST_EMAIL / E2E_ANALYST_PASSWORD
//             (optional: E2E_ANALYST2_EMAIL / E2E_ANALYST2_PASSWORD; E2E_AI=1 when the app has
//             SUMMARY_* configured and a real AI call is intended). Tests skip with the reason
//             when their variables are missing. See e2e/README.md.
//
// Traces and videos are OFF: a trace records every fill() value, including passwords.
// Screenshots are kept on failure only (password inputs are masked by the browser).
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "public", testMatch: /public\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
    { name: "seeded", testMatch: /(mvp-core|report-flow)\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: "npm run dev",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});

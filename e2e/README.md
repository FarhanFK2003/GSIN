# Browser tests (Task 15.2, Playwright)

```sh
npx playwright install chromium        # once: the browser build matching @playwright/test
npm run build && npx next start -p 3000 &
PLAYWRIGHT_BASE_URL=http://localhost:3000 npm run test:e2e
```

Without `PLAYWRIGHT_BASE_URL`, Playwright starts `npm run dev` itself.

## Projects

| Project | Needs | Tests |
|---|---|---|
| `public` | nothing (works with or without Supabase configured) | every protected page redirects anonymous visitors to sign-in with the return path; the sign-in page renders; report download and extraction retry are refused without a session; the cleanup cron refuses requests without its secret and leaks nothing |
| `seeded` | the app configured for a Supabase project seeded with `npm run seed`, and the seed Analyst's credentials | MVP Core chain: sign in → graph (≥ 3 reports, ≥ 1 exact, ≥ 1 similarity edge) → exact edge shows the shared indicator, both source reports and evidence → similarity edge reads "Potential Lead — not a confirmed match." → evidence opens through a short-lived signed URL; dashboard lists the seeded reports and enables generation for the related group; a wrong password is rejected; report submission with a text file upload, evidence viewing and a manual indicator |

Environment for `seeded` (tests skip with the reason when missing):

| Variable | Purpose |
|---|---|
| `E2E_ANALYST_EMAIL`, `E2E_ANALYST_PASSWORD` | Seed Analyst One (`analyst.one@gsin-seed.example`, password = the `SEED_ANALYST_PASSWORD` used for `npm run seed`) |
| `E2E_ANALYST2_EMAIL`, `E2E_ANALYST2_PASSWORD` | optional — Seed Analyst Two; checks another Analyst gets read-only access to Analyst One's report |
| `E2E_AI=1` | optional — also runs investigation report generation, view and Markdown download. **Makes a real AI call**: the app under test needs `SUMMARY_PROVIDER`, `SUMMARY_MODEL`, `AI_API_KEY` |

Notes:

- The report-flow test creates a uniquely named report each run. If the app under test has
  `EXTRACTION_*` configured, submission triggers a real AI extraction run.
- Traces and videos are disabled because a trace records every typed value, including
  passwords; screenshots are kept on failure only. Credentials come only from the
  environment and are never logged.
- The graph canvas is not keyboard-accessible, so edges are selected through the graph's
  "Relationships list — keyboard access" (each button selects the same edge as clicking it).

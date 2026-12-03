# GSIN — Global Scam Intelligence Network

GSIN turns isolated scam reports into connected, explainable fraud intelligence. Analysts
submit reports with evidence; indicators (URLs, phone numbers, social accounts, company
names, crypto wallets) are extracted, normalized and compared across all reports; the
resulting relationships are shown in an interactive investigation graph where every
connection can be traced back to its evidence.

**GSIN produces investigative leads, not legal determinations.** It never labels a person or
organization as criminal, never presents a similarity lead as a confirmed match, and never
publishes or transmits findings to third parties.

Built for Kiroween 2026. Specifications: [`.kiro/specs/gsin-fraud-intelligence-platform/`](.kiro/specs/gsin-fraud-intelligence-platform/).

## Features

| Area | What it does |
|---|---|
| Reports & evidence | Analyst sign-in (Supabase Auth); report submission; evidence (TXT, CSV, PDF, PNG/JPEG/GIF ≤ 10 MB) uploaded directly to private Storage, verified server-side (type, size, SHA-256) and viewed only through 60-second signed URLs |
| Extraction | AI indicator extraction (OpenAI-compatible API, strict JSON output, grounded in the evidence text), manual entry and correction with immutable original values; rate-limited |
| Normalization | Deterministic, versioned rules (URL canonicalization, E.164 phones via `libphonenumber-js`, case folding, crypto formats); unparseable values are flagged, never matched |
| Matching | `exact_match` on identical normalized values; `similarity_lead` for URLs differing only in TLD / subdomain (`url_tld_subdomain_v1`); full provenance; re-evaluation after corrections |
| Corroboration | `corroborated` only with independent exact-match evidence (different Analysts, evidence files and content hashes); `human-reviewed`, `disputed`, `invalidated` only by explicit Analyst action; audited |
| Graph | Cytoscape.js graph of reports and indicators; exact matches solid, leads dashed, items under review dotted; detail panel with evidence |
| Dashboard | Reports, recent relationships, indicators by corroboration level, selection of related reports |
| Investigation reports | AI summary with mandatory `[[report:…]]` / `[[indicator:…]]` citations (blocked without them), fixed disclaimer, Markdown download |

## Stack

Next.js 15 (App Router, Server Actions) · TypeScript · Tailwind CSS 4 · Supabase (PostgreSQL + RLS, Auth, Storage) · Cytoscape.js · Vitest + fast-check · Playwright · Vercel.

```
app/            pages, Server Actions, route handlers
lib/            server services (extraction, normalization, matching, corroboration, graph, dashboard, investigation, seed)
supabase/       migrations/ (schema, RLS, SECURITY DEFINER functions) and verify/ (SQL verification)
scripts/        seed script, database verification harness
e2e/            Playwright tests          integration/   Supabase integration tests
.kiro/specs/    requirements, design and tasks (the source of truth for every decision)
```

## Setup

Requirements: **Node.js 22.x, ≥ 22.18** (pinned in `package.json` `engines` and `.nvmrc`; the seed script uses Node's built-in TypeScript support and `unpdf` needs Node 22), npm, and a Supabase project (hosted, or local via `supabase start`).

```sh
npm install
cp .env.local.example .env.local   # fill in the values — never commit .env.local
```

| Variable | Needed for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the app (browser-safe; access is enforced by RLS) |
| `NEXT_PUBLIC_APP_URL` | the app's public origin, used for email-confirmation links (`http://localhost:3000` locally) |
| `SUPABASE_SERVICE_ROLE_KEY` | server only — privileged writes after authorization |
| `EXTRACTION_PROVIDER`, `EXTRACTION_MODEL`, `AI_API_KEY`, `AI_API_BASE_URL` | AI extraction (optional; manual entry works without) |
| `SUMMARY_PROVIDER`, `SUMMARY_MODEL` | investigation report generation (optional) |
| `CRON_SECRET` | the evidence cleanup cron (≥ 16 characters) |
| `SEED_ANALYST_PASSWORD` | `npm run seed` only |

AI configuration is validated lazily: without it the app runs and the AI features report a configuration error. No model ids are hard-coded.

Apply the database migrations in `supabase/migrations/` in file order (e.g. `supabase db push`, or run them in the SQL editor). They create all tables, RLS policies, privileged functions and the two private Storage buckets.

```sh
npm run dev           # http://localhost:3000
```

### Demo data

```sh
npm run seed          # needs SUPABASE_SERVICE_ROLE_KEY and SEED_ANALYST_PASSWORD
```

Creates two fictional Analysts (`analyst.one@gsin-seed.example`, `analyst.two@gsin-seed.example`, password = `SEED_ANALYST_PASSWORD`), three fictional reports with evidence, and lets the real matching engine discover the seven expected relationships (six exact matches, one similarity lead), which the script verifies. It is idempotent: a second run creates nothing. All seed data is fictional; phone numbers come from ranges reserved for fiction (NANPA 555-0100–0199, Ofcom 020 7946 0xxx).

## Tests

| Command | What it runs | Needs |
|---|---|---|
| `npm run typecheck`, `npm run lint` | TypeScript and ESLint | — |
| `npm test` | unit, property-based (fast-check) and in-process integration tests with fakes / in-memory stand-ins | — |
| `npm run test:db` | SQL verification of schema, RLS, privileged functions, provenance, matching, corroboration, seed and guardrails, plus multi-session race checks | PostgreSQL + `psql`; see below |
| `npm run test:integration` | the real services against a **real Supabase instance** | `GSIN_IT_SUPABASE_*` — see [`integration/README.md`](integration/README.md); skipped (never "passed") without them |
| `npm run test:e2e` | Playwright browser tests; `public` needs nothing, `seeded` needs a seeded project | see [`e2e/README.md`](e2e/README.md) |

`npm run test:db` against a disposable plain PostgreSQL 17 database (a Supabase stand-in shim is applied first — **this is not a Supabase test**):

```sh
GSIN_VERIFY_DB_URL=postgresql://postgres@127.0.0.1:54329/gsin_verify npm run test:db -- --bootstrap-plain-postgres
```

or, with migrations already applied to a local Supabase: `GSIN_VERIFY_DB_URL=<local db url> npm run test:db`. Set `PSQL` if `psql` is not on `PATH`.

## Deployment (Vercel, invite-only demo)

GSIN is intended to be deployed as an **invite-only demo**: only Analysts created by an administrator can sign in; visitors cannot register. A successful local `npm run build` does **not** establish production readiness — the checklist at the end of this section has to pass on the deployed URL.

### Runtime

- **Node.js 22.x.** `package.json` declares `"engines": { "node": "22.x" }`, which Vercel uses for the build and the functions (it overrides the project's Node.js setting). `unpdf` (PDF text extraction) does not run on older versions.
- Long-running Server Actions (evidence finalization, report generation) declare `maxDuration = 60`.
- `vercel.json` schedules `GET /api/cron/evidence-cleanup` daily at 02:00 UTC (the Hobby-plan maximum). Vercel runs cron jobs on production deployments only and sends `Authorization: Bearer $CRON_SECRET`.
- **Function region:** set it close to the Supabase project's region (Vercel → Project → Settings → Functions → Function Region). Look up the Supabase region in the Supabase project settings; do not guess it. Every request makes several Supabase round trips, and AI extraction plus matching must finish within 60 seconds.

### Environment variables (Vercel → Project → Settings → Environment Variables)

Set these for the **Production** environment only. Never copy `.env.local` into the repository or into a deployment artifact; enter each value in Vercel.

| Group | Variables | Notes |
|---|---|---|
| Public (inlined into the browser bundle at build time) | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_APP_URL` | `NEXT_PUBLIC_APP_URL` must be the **production URL** (e.g. `https://<your-domain>`), not `localhost`. The CSP allows exactly the origin of `NEXT_PUBLIC_SUPABASE_URL`. |
| Server-only secrets | `SUPABASE_SERVICE_ROLE_KEY`, `AI_API_KEY`, `CRON_SECRET` | `CRON_SECRET` ≥ 16 characters. Mark them sensitive. |
| Server-only configuration | `EXTRACTION_PROVIDER`, `EXTRACTION_MODEL`, `SUMMARY_PROVIDER`, `SUMMARY_MODEL`, `AI_API_BASE_URL` | Optional; without them the AI features report a configuration error and manual entry still works. |
| Do **not** set on Vercel | `SEED_ANALYST_PASSWORD`, `GSIN_IT_*`, `E2E_*`, `PLAYWRIGHT_BASE_URL` | Local seeding and test tooling only. |

- **The service-role key and the AI key must never be given a `NEXT_PUBLIC_` name.** Anything prefixed `NEXT_PUBLIC_` is embedded in JavaScript that every visitor downloads.
- `NEXT_PUBLIC_*` values are fixed at build time: **changing one requires a new deployment** (a redeploy that rebuilds, not a restart). This includes the Supabase URL used by the Content-Security-Policy.
- **Preview deployments must not receive the production service-role, AI or cron secrets.** Previews run on other URLs from other branches; with the production keys they would write to the production database and spend the production AI budget. Leave the Preview environment without these variables (privileged actions then fail closed), or point previews at a separate Supabase project. Keep Vercel's Deployment Protection enabled for previews.

### Supabase configuration (dashboard; done manually by the project owner)

Exact menu names vary between Supabase dashboard versions.

1. **Disable public sign-ups** — Authentication → Sign In / Providers → turn off *Allow new users to sign up*. This setting is what enforces invite-only access: the sign-up form calls Supabase Auth directly from the browser with the public anon key, so hiding a link or page in the app would not stop anyone from calling the Auth API. With sign-ups disabled, the app's sign-up form shows "New account registration is disabled. Contact the platform administrator."
2. **Create demo Analyst accounts administratively** — Authentication → Users → *Add user* → *Create new user*, with *Auto Confirm User* checked and a strong password, which you give to the Analyst out of band. (`npm run seed` creates the two fictional seed Analysts the same way.) Do not use *Invite user* or magic links: the app has no invite or password-setup page, and `/auth/confirm` accepts only sign-up confirmation links. There is no self-service password reset; reset passwords in the dashboard.
3. **URL configuration** — Authentication → URL Configuration: set *Site URL* to the production URL, and add `https://<your-domain>/auth/confirm` to *Redirect URLs*. Remove `localhost` entries you no longer need.
4. **SMTP** — Supabase's built-in email service is heavily rate-limited and meant for development. With sign-ups disabled and accounts created already confirmed, the demo sends no confirmation emails. If you ever re-enable sign-ups or any email flow, configure a custom SMTP server first (Authentication → Emails → SMTP Settings).

The database migrations are already applied to the existing project; deploying the app does not change the schema.

### Security headers

`next.config.ts` sets `poweredByHeader: false` and, on every response, the headers built in `lib/security/securityHeaders.ts`:

| Header | Purpose |
|---|---|
| `Content-Security-Policy` | `default-src 'self'`; scripts and styles from the app (`'unsafe-inline'`, see below; `'unsafe-eval'` only in `next dev`); `connect-src` and `img-src` add only the configured Supabase origin (browser Auth calls, direct evidence uploads, signed evidence image URLs); `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` (no framing / clickjacking) |
| `X-Content-Type-Options: nosniff` | browsers never reinterpret a response as another content type |
| `Referrer-Policy: strict-origin-when-cross-origin` | report ids and query strings are not sent to other sites |
| `X-Frame-Options: DENY` | framing protection for browsers without `frame-ancestors` |
| `Permissions-Policy` | camera, microphone, geolocation, payment and USB are disabled |
| `X-Robots-Tag: noindex, nofollow` | demo only (with the root layout's `robots` metadata): asks search engines not to index; **not** access control |

Known CSP limitations:
- `script-src` includes `'unsafe-inline'` because Next.js's hydration uses inline scripts and GSIN does not use per-request nonces (which would require a nonce in middleware and dynamic rendering of every page). The policy still blocks scripts from any other origin, plugins, framing and foreign form targets. All user, evidence and AI text is rendered as text, never as HTML (guardrail tests).
- Verified so far only in development (`next dev`, Chromium) on the signed-out pages, including the browser's call to Supabase Auth; the signed-in flows (graph, evidence upload and image preview, report generation) have not been browser-tested under the policy. Check them in the smoke test below.
- Vercel's preview toolbar (loaded from `vercel.live`) is blocked by the CSP on preview deployments.
- HSTS is not set by the app; Vercel serves HTTPS and adds `Strict-Transport-Security` itself.

### Post-deployment smoke test

Run against the production URL, and record only what was actually observed:

- [ ] Response headers on `/auth/sign-in` include the CSP, `X-Content-Type-Options`, `Referrer-Policy`, `X-Robots-Tag`, and no `X-Powered-By`.
- [ ] Signed out: `/`, `/dashboard`, `/graph` redirect to `/auth/sign-in`; `/api/cron/evidence-cleanup` returns 401 without the secret.
- [ ] Sign-up is refused: submitting `/auth/sign-up` shows "New account registration is disabled", and no user appears in Supabase.
- [ ] Sign in as an administratively created Analyst; sign out works.
- [ ] Dashboard and graph load; an exact-match edge and a potential-lead edge open their detail panels; the browser console shows **no CSP violations**.
- [ ] Open evidence: an image previews inline and a text/PDF file opens through its 60-second signed URL.
- [ ] (Creates data — only with approval) submit a report, upload a PDF and a text file, and confirm server-side verification and text extraction (proves `unpdf` runs on Vercel's Node 22).
- [ ] (Creates data and calls the AI provider — only with approval) AI extraction and investigation report generation.
- [ ] Vercel → Cron Jobs: trigger `evidence-cleanup` once and check that it returns 200.
- [ ] Vercel function logs show no configuration errors and no secret values.

## Verification status

What has been run in this repository's development environment:

- typecheck, lint, the unit suite, the production build and a client-bundle scan for server secrets and privileged identifiers;
- `npm run test:db` on **local PostgreSQL 17 with a Supabase stand-in shim** (not hosted Supabase);
- Playwright `public` project in Chromium against a production build without Supabase configured;
- **MVP Core checkpoint (Task 12) on a hosted Supabase test project**, with `npm run dev` and Chromium: `npm run seed` twice (nothing created on either run, 7 of 7 expected relationships), sign-in through Supabase Auth, the graph's exact-match and potential-lead edges and their detail panels, and evidence opened through a 60-second signed Storage URL; the Playwright `seeded` spec `e2e/mvp-core.spec.ts` passed (4 passed, the real-AI test skipped). See design.md, "MVP Core Checkpoint (Task 12)".
- **Supabase integration and E2E tests (Task 15) on the same hosted test project**: `npm run test:integration` 9 passed (real Auth, database, PostgREST and Storage; AI provider mocked); Playwright `report-flow.spec.ts` 1 passed in Chromium (report submission, direct-to-Storage evidence upload and server verification, signed evidence URL, manual indicator), with AI extraction disabled for the run. Their fictional, uniquely tagged test records remain in that project.

Not yet run: real AI extraction / summary calls under test (the `E2E_AI` investigation-report test is skipped), a production build against Supabase, browsers other than Chromium, and a hosted deployment.

## Safety guardrails

- Similarity leads are labelled "Potential Lead — not a confirmed match" everywhere and can never be corroborated (database CHECK); a lead an Analyst has reviewed is shown as "Reviewed by an Analyst — still a potential lead, not a confirmed match".
- Relationships that no longer satisfy their rule move to `needs_review` and never count as evidence; provenance columns are immutable and rows are never deleted by the application.
- Corroboration requires independent evidence; `human-reviewed` is set only by an explicit, audited Analyst action.
- Investigation reports are blocked unless every source report and a shared indicator are cited; accusatory or overconfident wording is blocked; a fixed disclaimer is stored with every report; AI text is rendered as plain text.
- Every privileged database function is executable only by the service role, which the server uses only after `getUser()` and an ownership / authorization check; RLS is enabled on every table; the audit log is append-only; evidence buckets are private.
- The only outbound calls go to the configured AI provider; nothing is published or sent to third parties.

## How Kiro was used

GSIN was built spec-first with Kiro's spec workflow. The specs in [`.kiro/specs/gsin-fraud-intelligence-platform/`](.kiro/specs/gsin-fraud-intelligence-platform/) are:

- `requirements.md` — user stories with EARS-style acceptance criteria ("WHEN … THE GSIN Platform SHALL …");
- `design.md` — architecture, data model, security boundaries and 14 correctness properties, extended during implementation with "as implemented" sections that record every decision made along the way;
- `tasks.md` — 16 tasks with dependencies, each traced to requirements.

The implementation followed `tasks.md` one task at a time, using Claude Code as the coding assistant: each task was implemented against the specs, verified, reviewed and committed separately (see the commit history). Ambiguities in the specs were resolved by explicit decisions recorded in `design.md`. No Kiro steering files or hooks were used.

## License

[MIT](LICENSE)

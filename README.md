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

Requirements: **Node.js ≥ 22.18** (the seed script uses Node's built-in TypeScript support), npm, and a Supabase project (hosted, or local via `supabase start`).

```sh
npm install
cp .env.local.example .env.local   # fill in the values — never commit .env.local
```

| Variable | Needed for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the app (browser-safe; access is enforced by RLS) |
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

## Deployment (Vercel)

Set the environment variables above in the Vercel project (server-only values without the `NEXT_PUBLIC_` prefix). `vercel.json` schedules `GET /api/cron/evidence-cleanup` daily at 02:00 UTC (the Hobby-plan maximum); Vercel sends `Authorization: Bearer $CRON_SECRET`. Long-running Server Actions (evidence finalization, report generation) declare `maxDuration = 60`. Add the deployment URL to Supabase Auth's redirect URLs (`/auth/confirm` handles email confirmation).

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

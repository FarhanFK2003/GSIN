# Implementation Plan: GSIN Fraud Intelligence Platform

## Overview

Build the MVP Core chain first (seed data → extraction → normalization → matching → graph → evidence inspection), then layer secondary capabilities (dashboard, investigation reports) on top. The stack is Next.js 15 (App Router, TypeScript), Tailwind CSS, Supabase, Cytoscape.js, Vitest/fast-check/Playwright. All processing is in-request with user-triggered retries; no queues or microservices.

Tasks are ordered so each step wires into the previous one: the database schema and RLS exist before the code that writes to it, the matching engine exists before the graph that displays its output, and the seed script verifies the whole core chain end-to-end.

## Tasks

- [x] 1. Set up project structure and core infrastructure
  - Initialize Next.js 15 App Router project with TypeScript and Tailwind CSS 4
  - Install dependencies per the design's version matrix (`@supabase/ssr`, `@supabase/supabase-js`, `cytoscape`, `libphonenumber-js`, `unpdf`, `zod`, `vitest`, `fast-check`, `@playwright/test`)
  - Create `lib/supabase/client.ts`, `lib/supabase/server.ts`, `lib/supabase/admin.ts`, and `lib/supabase/requireAnalyst.ts` (auth guard: SSR client → `getUser()` → operation authorization → admin client)
  - Create `middleware.ts` for session refresh and unauthenticated redirect (per design), excluding `/auth` and static assets
  - Set up Vitest with `vitest --run` (no watch) and Playwright config
  - Create `.env.local.example` with all required env vars; AI-specific config (`EXTRACTION_MODEL` / `SUMMARY_MODEL`, provider API keys) is NOT validated at app startup — application starts and runs without it; validation is lazy at provider initialization/invocation (see 5.1, 14.1)
  - _Requirements: 12.1, 12.2, 15.2_

- [x] 2. Database schema, migrations, and RLS
  - [x] 2.1 Create enum types, core tables, and indexes
    - Write Supabase migration with `indicator_type_enum`, `corroboration_level_enum`, `relationship_type_enum`
    - Create `scam_reports`, `evidence_files` (with `content_hash` + index), `indicators` (with `original_extraction_value`), `relationships`, `indicator_corroboration_evidence`, `analyst_audit_log`, `investigation_reports`, `investigation_report_sources` per the design DDL
    - Enforce relationship integrity: canonical ordering CHECK (`report_a_id < report_b_id`), no self-relationship CHECK, metadata completeness CHECK, `relationships_unique_pair` unique index
    - Add nullable unique `seed_key` column (e.g., on `scam_reports`, `evidence_files`, `indicators`, `relationships`) reserved for deterministic seed identifiers (see 11.1); unique index on it
    - _Requirements: 3.4, 14.1, 8.3_

  - [x] 2.2 Create provenance immutability trigger
    - Implement `protect_indicator_provenance()` BEFORE UPDATE trigger on `indicators` rejecting changes to `original_extraction_value`, `extraction_method`, `extraction_timestamp`, `extracted_by_analyst_id`, `extraction_model_id`
    - _Requirements: 14.2, 8.1_

  - [x] 2.3 Create RLS policies
    - Enable RLS on all tables with the design's policies: read-all for authenticated on reports/indicators/relationships/evidence metadata; insert-own on scam reports only; no direct insert/update/delete of evidence metadata by authenticated users — evidence metadata is created only by trusted server-side service-role workflows after validating and hashing the uploaded file; append-only audit log, read-own for authenticated, inserts only by trusted server-side service-role workflows; service-role-only writes to shared intelligence data
    - _Requirements: 15.1_

  - [x] 2.4 Verify schema integrity constraints
    - Write integration tests (against local `supabase start`) asserting: duplicate relationship insert is rejected, self-relationship rejected, provenance update rejected, report deletion with active relationships blocked
    - _Requirements: 8.4, 14.1, 3.2_
    - (This sub-task covers Property 13 and provenance-immutability verification at the DB level)
    - Status: implemented as `supabase/verify/*.sql` + `npm run test:db`; verified on a PostgreSQL 17 stand-in with a Supabase shim — re-run against `supabase start` before deployment

- [x] 3. Authentication pages and flows
  - [x] 3.1 Build sign-in and sign-up pages
    - Create `/auth/sign-in` and `/auth/sign-up` pages using Supabase email auth via the browser client
    - _Requirements: 11.1_

  - [x] 3.2 Enforce route protection and analyst attribution
    - Verify middleware redirects unauthenticated visitors from all report/graph/dashboard pages; verify every Server Action calls `getUser()` and associates the acting Analyst with created records
    - _Requirements: 11.2, 11.3_

- [x] 4. Report submission and evidence pipeline
  - [x] 4.1 Implement `submitReport` Server Action
    - Validate with zod: title and description required, description non-whitespace, max 10,000 chars, null-byte strip; reject with field-identifying error on missing description; accept text-only reports
    - _Requirements: 1.1, 1.3, 1.4, 1.5_

  - [x] 4.2 Implement file validation and storage service
    - Create `lib/storage/storageService.ts`: magic-byte/MIME allowlist (PNG/JPEG/GIF/PDF/TXT/CSV), 10 MB and 10-file limits, SHA-256 `content_hash` computed server-side from the actual uploaded bytes, generate a UUID per file for the storage object name (`<reportId>/<uuid>.<ext>` in the private buckets), preserve the original uploaded filename as metadata on the `evidence_files` row (stored in `file_name`; never use the original filename in the storage path), per-file error retention on partial failure
    - Direct-to-Storage upload lifecycle (design: "Evidence Upload Lifecycle"): authorize → `evidence_upload_reservations` row + signed upload URL for the private `evidence-uploads` quarantine bucket → browser uploads directly → server finalization re-validates the actual bytes, copies them into the private `evidence` bucket and inserts metadata through service-role-only database functions; idempotent finalization; failed/expired uploads deleted; authenticated Vercel Cron cleanup (`/api/cron/evidence-cleanup`); no evidence bytes pass through a Vercel request body
    - _Requirements: 1.2, 15.4_

  - [x] 4.3 Implement evidence text extraction pipeline
    - Route per MIME: direct text for TXT/CSV, `unpdf` for PDF text layer, AI VLM (via ExtractionProvider) for images; record `extraction_path` and per-file `extraction_status`/`extraction_error`; failed file extraction never blocks report submission
    - _Requirements: 1.1, 1.2_

  - [x] 4.4 Build report submission UI
    - Create `/reports/new` form: title, description, manual URLs/phones, file picker; create the report, then upload and finalize each file directly to Storage with per-file progress; display per-file errors and submission validation errors; success redirects to report detail
    - Owner-only "Add evidence" on `/reports/[id]` (same direct-upload flow, ten-file limit), so partially failed uploads can be completed
    - _Requirements: 1.1, 1.5_

  - [x] 4.5 Implement evidence inspection with signed URLs
    - Create signed-URL route/Server Action issuing short-lived (60s) Supabase Storage URLs only after `getUser()` auth; build evidence viewer component used from report and graph detail panels
    - _Requirements: 1.2, 4.1, 6.2, 15.1_

  - [x]* 4.6 Write unit tests for submission validation and file validation
    - Test missing/whitespace description rejection, size/type/magic-byte rejections, hash computation
    - **Property 10: Missing Description Rejected** — **Validates: Requirements 1.5**

- [x] 5. AI extraction provider and indicator storage
  - [x] 5.1 Implement ExtractionProvider interface and OpenAI implementation
    - Create `lib/extraction/providerFactory.ts` selecting provider from `EXTRACTION_PROVIDER` env; implement `OpenAIExtractionProvider` with `extractIndicators` (structured JSON response for all five indicator types) and `extractTextFromImage` (base64 VLM call); on initialization and on each invocation, check required env (`AI_API_KEY`, `EXTRACTION_MODEL`) and return a descriptive configuration error (e.g., "EXTRACTION_MODEL is not configured — set it to enable AI extraction") instead of a generic failure; 30-second timeout, `{ success, error }` failure wrapping
    - _Requirements: 2.1, 2.2, 12.3_

  - [x] 5.2 Implement indicator persistence with provenance
    - Store indicators with report/evidence references, extraction method (model id or `manual_entry`), timestamp, review status, confidence; `confidence < 0.5` → `review_status='flagged'`, `corroboration_level='unverified'`; extraction failure preserves report and sets report-level `extraction_status='failed'` with retry endpoint `/api/extract/retry/[reportId]`
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.7, 2.8_

  - [x] 5.3 Implement manual indicator entry and edit with provenance retention
    - Analyst can add indicators (`extraction_method='manual_entry'` + analyst id + timestamp) and edit proposed indicators; corrected `raw_value` stored while `original_extraction_value` preserved
    - An edit that changes `normalized_value` must trigger re-evaluation of every existing relationship involving that indicator (design: "Relationship revalidation after indicator correction"); the re-evaluation itself is implemented in 7.2 and wired into this edit path then
    - _Requirements: 2.6, 2.8_

  - [x] 5.4 Build indicator review UI
    - Create `/reports/[id]` review panel: extracted indicators with confidence badges, yellow flag for low-confidence, per-file extraction errors, retry extraction, manual entry, edit with provenance display
    - _Requirements: 2.4, 2.5, 2.6, 8.2_

  - [x]* 5.5 Write unit and property tests for extraction and indicator storage
    - Test request building, response parsing, confidence thresholds with mocked AI API
    - **Property 5: Indicator Provenance Completeness** — **Validates: Requirements 2.3, 2.7, 2.8, 8.1, 14.2**
    - **Property 9: Edit Preserves Original Extraction** — **Validates: Requirements 2.6**
    - **Property 11: Confidence Threshold Flagging** — **Validates: Requirements 2.4**

- [x] 6. Normalization engine
  - [x] 6.1 Implement `normalizeIndicator` for all indicator types
    - URL canonicalization (lowercase host, strip default ports/tracking params, ordered params), phone E.164 via `libphonenumber-js` `parsePhoneNumberWithError` + `isValid()` + `.number`, pass-through rules for social/company/crypto; return `null` for unparseable phones (stored flagged, excluded from matching); record `normalization_rule` id per rule
    - _Requirements: 3.3_

  - [x]* 6.2 Write property tests for normalization
    - **Property 1: Normalization Idempotence** — **Validates: Requirements 3.3**
    - **Property 2: Phone E.164 Round Trip** — **Validates: Requirements 3.3**

- [x] 7. Matching engine
  - [x] 7.1 Implement `runMatching` with exact_match and similarity_lead
    - Compare new report's normalized indicators against all existing reports; exact_match for identical normalized values; similarity_lead for URL pairs differing only in TLD/subdomain (similarity score in (0,1)); unparseable/flagged phones excluded; record all relationship provenance (type, shared indicators + source reports, normalization rule or similarity algorithm, timestamp, initial review status); no relationship for unconnected reports; idempotent via unique-pair index
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.6_

  - [x] 7.2 Implement indicator-ownership validation and retry matching
    - Before each INSERT, SELECT both indicators' `report_id` and validate membership; discard and log invalid pairs; wrap in-request after submission; `Retry Matching` action re-invoking `runMatching`
    - Relationship revalidation: when an indicator's `normalized_value` changes (5.3 correction path), re-evaluate all existing relationships involving it; relationships that no longer satisfy their matching rule are moved to a review state / invalidated and never presented as valid exact-match intelligence; relationship rows are never deleted or rewritten and each state change is recorded in `analyst_audit_log`; re-running matching afterwards must not create duplicates (design: "Relationship revalidation after indicator correction")
    - _Requirements: 3.2, 14.1_

  - [x]* 7.3 Write unit and property tests for matching
    - Test exact/similarity detection with mocked normalizer output, symmetry, ownership validation
    - **Property 3: Matching Correctness** — **Validates: Requirements 3.1, 3.2, 3.5**
    - **Property 4: Match Type Assignment** — **Validates: Requirements 3.6**
    - **Property 13: No Self-Relationships** — **Validates: Requirements 3.2**

- [x] 8. Corroboration and independence
  - [x] 8.1 Implement independence checker
    - `checkIndependence`: for each candidate corroborating evidence instance, verify distinct analysts, distinct evidence files, distinct content hashes; failure reasons `same_analyst` / `same_evidence_file` / `duplicate_evidence_content`; record `indicator_corroboration_evidence` rows mapping each qualifying independent evidence instance to the indicator
    - _Requirements: 4.5, 4.6_

  - [x] 8.2 Implement corroboration transitions and analyst review actions
    - Corroboration is evaluated over qualifying independent evidence instances backing the same indicator: count distinct qualifying evidence instances where each is backed by a distinct analyst, a distinct evidence file, and a distinct content hash (per 8.1's three-way independence check) — NOT relationship edges and NOT report occurrences; escalate to `corroborated` only when ≥2 such independent evidence instances exist with exact_match on the shared normalized value; similarity leads never qualify as corroborating evidence and never escalate; `human-reviewed` only via explicit Analyst action (recorded in audit log with analyst id + timestamp); `disputed`/`invalidated` transitions recorded; independence-failure reason surfaced to Analyst
    - _Requirements: 4.4, 4.5, 4.6, 4.7, 4.8, 10.3_

  - [x] 8.3 Build review actions UI
    - Confirm/dispute/invalidate actions on indicator and relationship detail panels with audit attribution and corroboration-level display
    - _Requirements: 4.7, 4.8, 11.3_

  - [x]* 8.4 Write unit and property tests for corroboration
    - **Property 7: Corroboration Requires Independence** — **Validates: Requirements 4.4, 4.5**
    - **Property 8: Independence Failure Reason Recorded** — **Validates: Requirements 4.6**
    - **Property 14: Human-Reviewed Audit Completeness** — **Validates: Requirements 4.7**

- [x] 9. Checkpoint - Core backend chain verified
  - Ensure all tests pass (unit, property, schema integration), ask the user if questions arise.
  - _Requirements: 5.3 (backend half)_

- [x] 10. Investigation Graph
  - [x] 10.1 Build graph data API
    - Server-side data fetch assembling nodes (reports, indicators by category) and edges (relationships with type, corroboration level, shared value, provenance) for the graph page
    - _Requirements: 6.1, 6.3_

  - [x] 10.2 Implement Cytoscape.js graph component
    - Client component at `/graph`: distinct node styles per type (report vs indicator category), edge styles per type (solid exact_match, dashed similarity_lead), disputed/invalidated indicators visually distinguished, flagged indicators dashed border; pan/zoom/re-layout preserving selection; render target < 3s for MVP dataset; < 500ms interaction response
    - _Requirements: 6.1, 6.3, 6.4, 6.5, 13.1, 13.2_

  - [x] 10.3 Build detail panel and evidence inspection
    - On node/edge click: detail panel showing source report, corroboration level, supporting evidence; for edges: relationship type, shared indicators, normalized values, match method, source report and evidence links opening the signed-URL evidence viewer; similarity leads labeled "Potential Lead" distinct from confirmed
    - _Requirements: 4.1, 4.2, 4.3, 6.2, 6.3_

- [x] 11. Seed script
  - [x] 11.1 Write synthetic data and seed script
    - `scripts/seed.ts` (run via `npx tsx`): service-role client, reliably idempotent via deterministic `seed_key` values (e.g., `seed:report:A`, `seed:evidence:A:1`, `seed:indicator:A:url`) with per-entity idempotent upserts keyed on `seed_key` — repeated execution never creates duplicate reports, evidence, indicators, or relationships, including recovery after a partial seed failure (skip-or-update per entity rather than abort, so a prior failed run is repaired on the next run); two seed Analysts; Reports A/B/C with the design's indicators (shared URL/Telegram/company, E.164 phones in reserved fictional ranges, similarity pair `.net` vs `.org`); evidence files uploaded to storage (skip upload when an object with the same content hash/seed key already exists); indicators with `extraction_method='seed_script'` and full provenance; matching run per report
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

  - [x] 11.2 Verify expected relationships after seeding
    - Automated check asserting the seven expected relationships: A↔B ×3 exact, A↔C ×2 exact, B↔C exact (company), B↔C similarity_lead (URL pair); both types discovered without manual intervention on a fresh environment
    - _Requirements: 9.6, 5.3_

- [x] 12. Checkpoint - MVP Core demonstrable end-to-end
  - Run seed, sign in, view graph, click exact and similarity edges, inspect evidence; ensure the full chain works in one session. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 5.1, 5.3_
  - Status: verified 2026-12-03 on a hosted Supabase test project in Chromium (Playwright-driven, `npm run dev`): seed run twice (nothing created, 7 of 7 expected relationships), sign-in through Supabase Auth, graph with 6 exact + 1 potential-lead seed relationships, exact-edge and lead-edge panels, evidence through a 60-second signed URL, no console errors; `e2e/mvp-core.spec.ts` (seeded) 4 passed / 1 skipped (real-AI test). Not covered: production build against Supabase, other browsers, real AI calls, new evidence uploads (Task 15), Vercel. Details: design.md, "MVP Core Checkpoint (Task 12)"

- [x] 13. Investigation Dashboard (secondary)
  - [x] 13.1 Build dashboard views
    - `/dashboard`: report list, recent relationships, indicators grouped by corroboration level, with links into graph and report pages
    - _Requirements: 7.1_

  - [x] 13.2 Implement report selection flow
    - UI to select a set of related reports and trigger investigation report generation
    - _Requirements: 7.2_

- [x] 14. Investigation Report generation (secondary)
  - [x] 14.1 Implement SummaryProvider and report generator
    - `lib/investigation/reportGenerator.ts` with SummaryProvider from env; SummaryProvider init/invocation lazily validates its required env (e.g., `SUMMARY_MODEL`, API key) and returns a descriptive configuration error (e.g., "SUMMARY_MODEL is not configured — set it to enable report generation") — never a startup failure; prompt with `[[indicator:<id>]]` / `[[report:<id>]]` citation markers; regex extraction; `CitationValidationError` when citations empty or any requested report uncited; similarity leads presented as potential leads; mandatory disclaimer text (leads, not legal determinations)
    - _Requirements: 7.2, 7.3, 7.4, 10.1, 10.2_

  - [x] 14.2 Build report view and download
    - `/investigations/[id]` view with cited indicators/reports, disclaimer, and download; report persisted via service role after validation only
    - _Requirements: 7.4, 7.5_

  - [x]* 14.3 Write unit and property tests for report generation
    - Citation regex, blocking behavior with mocked AI
    - **Property 12: Citation Blocking** — **Validates: Requirements 7.3**

- [x] 15. E2E and integration verification
  - Status: executed 2026-12-03 against the hosted Supabase test project (dedicated, confirmed disposable): `npm run test:integration` 9 passed / 0 failed / 0 skipped (`GSIN_IT_REQUIRED=1`; AI provider mocked); Playwright `seeded` in Chromium against `npm run dev`: `mvp-core.spec.ts` 4 passed / 1 skipped (real-AI investigation report, `E2E_AI` unset; run during Task 12), `report-flow.spec.ts` 1 passed (app started with AI extraction disabled, so no AI call; the first run failed on an ambiguous test selector, fixed and re-run once). Test data was created as approved and left in place (append-only audit). Not covered: real AI calls, other browsers, a production build, Vercel. Details: design.md, "Integration Tests" and "End-to-End MVP Core Test"
  - [x] 15.1 Write Supabase integration tests
    - Full submission with mocked AI → indicators with provenance; two reports sharing indicator → relationship; RLS anon-rejection/authenticated-read; upload and retrieval; corroboration upgrade on independent indicators
    - _Requirements: 2.3, 3.2, 15.1, 4.5_

  - [x] 15.2 Write Playwright E2E for MVP Core chain
    - Sign in → seeded graph: ≥3 report nodes, ≥1 exact edge, ≥1 similarity edge; exact edge click shows shared indicator + evidence links; similarity edge labeled "Potential Lead"; evidence link opens viewer
    - _Requirements: 5.1, 5.3, 6.2, 4.1, 4.2_

- [x] 16. Final checkpoint - All tests pass and safety guardrails verified
  - Ensure all tests pass, ask the user if questions arise.
  - Verify guardrails: no automated external publication, similarity leads never confirmed, human-reviewed requires Analyst, disclaimer present in reports.
  - _Requirements: 10.1, 10.2, 10.3, 10.4_
  - Status: verified 2026-12-04. Local: typecheck, lint, `npm test` 670 passed, `npm run test:db` (PostgreSQL 17 + stand-in shim) 461 SQL + 59 race checks passed, including the 16 catalog-wide guardrail checks. Hosted test project, read-only: anon gets 401 from the API (no table, no function visible) and sees no Storage objects. Integration and seeded E2E suites passed in Tasks 12/15 and were not re-run (they write data). Changes: a human-reviewed similarity lead is labelled "Reviewed by an Analyst — still a potential lead, not a confirmed match" everywhere (approved: presentation only, transitions unchanged); provider configuration errors no longer echo the configured value; new static checks for other outbound channels. Not verified: a production build/bundle scan in this pass (dev server running), Vercel. Details: design.md, "Final Guardrail Verification (Task 16)"

## Notes

- Tasks marked with `*` are optional test sub-tasks and can be skipped for a faster MVP; core implementation sub-tasks are never optional
- Property test sub-tasks each reference the design's Correctness Properties and the requirement clauses they validate
- MVP Core is tasks 1–12; tasks 13–14 are secondary and must not break the core chain (isolated modules, independent tests)
- Matching/extraction retries are user-triggered; there are no background queues
- Task 5 depends on task 4's evidence pipeline; task 7 depends on task 6; the graph (10) depends on 7–8

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3"] },
    { "id": 2, "tasks": ["2.4", "3.1"] },
    { "id": 3, "tasks": ["3.2", "4.1", "4.2"] },
    { "id": 4, "tasks": ["4.3", "4.4"] },
    { "id": 5, "tasks": ["4.5", "4.6", "5.1"] },
    { "id": 6, "tasks": ["5.2"] },
    { "id": 7, "tasks": ["5.3", "5.4"] },
    { "id": 8, "tasks": ["5.5", "6.1"] },
    { "id": 9, "tasks": ["6.2", "7.1"] },
    { "id": 10, "tasks": ["7.2"] },
    { "id": 11, "tasks": ["7.3", "8.1"] },
    { "id": 12, "tasks": ["8.2"] },
    { "id": 13, "tasks": ["8.3", "8.4"] },
    { "id": 14, "tasks": ["9"] },
    { "id": 15, "tasks": ["10.1"] },
    { "id": 16, "tasks": ["10.2"] },
    { "id": 17, "tasks": ["10.3"] },
    { "id": 18, "tasks": ["11.1"] },
    { "id": 19, "tasks": ["11.2"] },
    { "id": 20, "tasks": ["12"] },
    { "id": 21, "tasks": ["13.1", "14.1"] },
    { "id": 22, "tasks": ["13.2", "14.2", "14.3"] },
    { "id": 23, "tasks": ["15.1"] },
    { "id": 24, "tasks": ["15.2"] },
    { "id": 25, "tasks": ["16"] }
  ]
}
```

# Design Document

## Overview

The Global Scam Intelligence Network (GSIN) is a Next.js web application that transforms isolated scam reports into a connected fraud intelligence graph. Analysts submit reports with evidence; an AI Extraction Service reads the evidence and returns structured indicators; a normalization and matching engine discovers relationships between reports; and an interactive Cytoscape.js graph presents the results.

The MVP core chain is strictly linear and must be unbreakable:

```
Report Submission → Evidence Upload → AI Extraction → Indicator Review
       → Normalization → Cross-Report Matching → Graph Visualization → Evidence Inspection
```

Secondary capabilities (Investigation Report generation, dashboard analytics, bulk operations) are layered on top and isolated so that their failure leaves the MVP core intact.

### Implementation Feasibility Constraints

The design is sized for a single developer in a hackathon timeframe:

- **No microservices, no background job queues, no additional infrastructure.** Everything runs inside the Next.js app deployed to Vercel, plus Supabase and the AI API. Post-submission processing (extraction, normalization, matching) is in-request async awaited inside the Server Action; retries are user-triggered actions (Retry Extraction, Retry Matching). The single exception is a lightweight, idempotent **Vercel Cron** cleanup endpoint for abandoned evidence uploads (see "Evidence Upload Lifecycle"); it is a scheduled HTTP call into the same app, not a queue or worker.
- **MVP-critical features** (must be complete and demonstrable end-to-end): report submission, evidence upload with per-type text extraction, AI indicator extraction, indicator normalization, exact_match and similarity_lead discovery, interactive Investigation Graph, evidence inspection, seed script with three synthetic reports.
- **Secondary features** (isolated, schedulable, and their loss must not break the core chain): Investigation Report generation (citations, disclaimer, download), dashboard analytics, bulk operations, non-essential integrations.
- Extraction and matching failures degrade gracefully: the core chain proceeds with manual indicator entry when AI extraction is unavailable.

**Technology stack**

| Concern | Choice |
|---|---|
| Framework | Next.js 15 (App Router), TypeScript |
| Styling | Tailwind CSS |
| Database / Auth / Storage | Supabase (PostgreSQL, Auth, Storage) |
| AI API | Cloud LLM (e.g., OpenAI GPT-4o or Anthropic Claude 3.5 — swappable behind `ExtractionProvider` / `SummaryProvider` interfaces) |
| Graph rendering | Cytoscape.js |
| Phone parsing/validation | libphonenumber-js (E.164 formatting) |
| PDF text extraction | unpdf (server-side, PDF text layer) |
| Test tooling | Vitest, fast-check (property-based), Playwright (E2E) |
| Deployment | Vercel |

### Dependency Version Matrix

Pinned to compatible current stable ranges (install with `npm i <pkg>`; the ranges below are constraints, not hard pins — pin exact versions in `package.json` lockfile at first install):

| Package | Version range | Notes |
|---|---|---|
| `next` | `^15.x` | App Router, Server Actions |
| `react` / `react-dom` | `^19.x` | Required by Next 15 |
| `@supabase/ssr` | `^0.6.x` | Current supported Supabase Auth package for Next.js App Router (replaces deprecated `@supabase/auth-helpers-*`) |
| `@supabase/supabase-js` | `^2.4x` | Peer of `@supabase/ssr` |
| `tailwindcss` | `^4.x` | Styling |
| `cytoscape` | `^3.30.x` | Graph rendering |
| `libphonenumber-js` | `^1.11.x` | Phone parse / validate / E.164 |
| `unpdf` | `^1.x` | PDF text extraction (server-side) |
| `vitest` | `4.1.12` (exact) | Unit + property tests (`vitest --run`). Deviates from the original `^3.x` range for security — see note below |
| `fast-check` | `^3.x` | Property-based testing |
| `@playwright/test` | `^1.4x` | E2E tests |
| `zod` | `^3.x` | Input validation |

Do not install `@supabase/auth-helpers-nextjs` — it is deprecated and superseded by `@supabase/ssr`.

**Vitest version deviation (security).** Vitest was originally specified as `^3.x`. Every Vitest 3.x release (latest 3.2.7) is affected by advisories with no 3.x fix: `tinypool` prototype-pollution gadgets leading to RCE (GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr — critical) and `@vitest/mocker` path traversal / code injection (GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8 — moderate). Vitest is therefore pinned to exactly `4.1.12`, the first release outside all affected ranges and the nearest major. Vitest is a dev/test-only dependency and is not shipped in the application bundle. Because npm 10's dependency resolver crashes on Vitest 4's optional peer chain through Vite 8 (`@vitejs/devtools` → `vitest@*`), Vite — a required peer of Vitest 4 — is declared explicitly and pinned to `7.3.8` (devDependency plus an npm `overrides` entry).

---

## Supabase SSR Integration

### Package and Pattern

The platform uses `@supabase/ssr` (not the deprecated `@supabase/auth-helpers-nextjs` or `@supabase/auth-helpers-shared`). Two helper factories cover all use cases:

```
lib/supabase/
  client.ts        ← browser client (Client Components)
  server.ts        ← server client (Server Components, Server Actions, Route Handlers)
  middleware.ts    ← session-refresh middleware
```

**Browser client** (`lib/supabase/client.ts`):

```typescript
import { createBrowserClient } from "@supabase/ssr";

export function createSupabaseBrowserClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}
```

**Server client** (`lib/supabase/server.ts`) — used in Server Components, Server Actions, and Route Handlers. Reads and writes cookies via the Next.js `cookies()` API:

```typescript
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return cookieStore.getAll(); },
        setAll(toSet) {
          try {
            toSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll called from a Server Component — read-only context, ignored
          }
        },
      },
    }
  );
}
```

**Middleware** (`middleware.ts` at project root) — refreshes the user session on every request so the access token stays current:

```typescript
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return request.cookies.getAll(); },
        setAll(toSet) {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          toSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );
  // Refresh session; use getUser() — not getSession() — for server-side auth
  const { data: { user } } = await supabase.auth.getUser();
  // Redirect unauthenticated users away from protected pages
  const isAuthPage = request.nextUrl.pathname.startsWith("/auth");
  if (!user && !isAuthPage) {
    return NextResponse.redirect(new URL("/auth/sign-in", request.url));
  }
  return response;
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
```

### Auth Verification in Server Actions and Route Handlers

Every Server Action and Route Handler that accesses protected data follows this guard pattern:

```typescript
const supabase = await createSupabaseServerClient();
const { data: { user }, error } = await supabase.auth.getUser();
if (!user || error) throw new Error("Unauthorized");
// Only then: use service-role client for privileged writes
```

`getUser()` is used (not `getSession()`), because `getUser()` re-validates the JWT with Supabase Auth on every call rather than relying on the cookie-cached session.

### Service-Role Boundary

The service-role client is instantiated exclusively inside Server Actions and Route Handlers, **after** `getUser()` confirms the caller is authenticated:

```typescript
// lib/supabase/admin.ts
import { createClient } from "@supabase/supabase-js";
export function createSupabaseAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!  // server-only env var — never NEXT_PUBLIC_
  );
}
```

`SUPABASE_SERVICE_ROLE_KEY` is never prefixed `NEXT_PUBLIC_` and must never be imported into any file that is also imported by a Client Component. The admin client bypasses RLS; every use must be preceded by an explicit authorization check (see the guard pattern above).

**Authenticated system jobs.** Two non-Analyst callers may use the service-role client, each behind its own explicit authorization: the seed script (trusted CLI, Task 11) and the evidence-upload cleanup cron endpoint (`/api/cron/evidence-cleanup`). The cron endpoint authenticates the caller by comparing `Authorization: Bearer <CRON_SECRET>` in constant time, fails closed (no work, HTTP 500) when `CRON_SECRET` is unset, and only then creates the admin client (`lib/supabase/systemAdmin.ts`). It never returns storage paths or tokens.

---

## Architecture

### High-Level Component View

```mermaid
graph TD
    Browser["Browser (Next.js Client Components)"]
    ServerActions["Next.js Server Actions / Route Handlers"]
    SupabaseDB[("Supabase PostgreSQL")]
    SupabaseStorage[("Supabase Storage")]
    SupabaseAuth["Supabase Auth"]
    ExtractionSvc["AI Extraction Service (cloud LLM)"]
    MatchingEngine["Normalization & Matching Engine (server-side module)"]
    SeedScript["Seed Script (Node.js CLI)"]

    Browser --> ServerActions
    ServerActions --> SupabaseDB
    ServerActions --> SupabaseStorage
    ServerActions --> ExtractionSvc
    ServerActions --> MatchingEngine
    MatchingEngine --> SupabaseDB
    SeedScript --> SupabaseDB
    SeedScript --> SupabaseStorage
    Browser --> SupabaseAuth
    ServerActions --> SupabaseAuth
```

### Request Flow — Report Submission

```mermaid
sequenceDiagram
    participant A as Analyst (Browser)
    participant SA as Server Action
    participant DB as Supabase DB
    participant S3 as Supabase Storage
    participant AI as Extraction Service
    participant ME as Matching Engine

    A->>SA: createReport(form fields + file manifests: name, type, size)
    SA->>DB: INSERT scam_reports (RLS client)
    SA->>DB: reserve_evidence_upload() per file (service role)
    SA->>S3: createSignedUploadUrl (evidence-uploads quarantine)
    SA-->>A: { reportId, uploads: [uploadId, path, token] }
    A->>S3: uploadToSignedUrl (bytes go browser → Storage directly)
    A->>SA: finalizeEvidenceUpload(uploadId) per file
    SA->>S3: download quarantined bytes; validate; SHA-256
    SA->>S3: upload verified bytes to evidence bucket
    SA->>DB: finalize_evidence_upload() → INSERT evidence_files
    SA->>AI: extractIndicators(report text, evidence content)
    AI-->>SA: IndicatorExtractionResult[]
    SA->>DB: INSERT indicators (with provenance)
    SA->>ME: runMatching(newReportId)
    ME->>DB: SELECT existing indicators
    ME->>DB: INSERT/UPDATE relationships
    SA-->>A: { reportId, indicators, relationships }
```

### Layered Architecture

```
┌──────────────────────────────────────────────────┐
│  Presentation Layer (Next.js App Router pages)   │
│  - /dashboard                                    │
│  - /reports/new, /reports/[id]                   │
│  - /graph                                        │
│  - /investigations/[id]                          │
├──────────────────────────────────────────────────┤
│  API / Server Action Layer                       │
│  - actions/reports.ts                            │
│  - actions/indicators.ts                         │
│  - actions/relationships.ts                      │
│  - actions/investigations.ts                     │
│  - api/extract/route.ts (internal)               │
├──────────────────────────────────────────────────┤
│  Service Layer (pure server-side modules)        │
│  - lib/extraction/extractionService.ts           │
│  - lib/matching/normalization.ts                 │
│  - lib/matching/matchingEngine.ts                │
│  - lib/matching/independenceChecker.ts           │
│  - lib/investigation/reportGenerator.ts          │
├──────────────────────────────────────────────────┤
│  Data Access Layer                               │
│  - lib/supabase/client.ts  (browser SSR client)  │
│  - lib/supabase/server.ts  (server SSR client)  │
│  - lib/supabase/admin.ts   (service-role)       │
│  - lib/supabase/requireAnalyst.ts (auth guard)  │
│  - lib/storage/storageService.ts                 │
└──────────────────────────────────────────────────┘
```

### Supabase Client vs Service-Role Boundary

- **Anon/user client** (`createBrowserClient` in Client Components, `createServerClient` with the `cookies()` adapter in Server Components/Actions/Route Handlers): used for all Analyst-facing read operations; subject to Row-Level Security.
- **Service-role client** (`createClient` with `SUPABASE_SERVICE_ROLE_KEY`, imported only in `lib/supabase/admin.ts`): used only inside Server Actions and Route Handlers, and only after the caller has been authenticated via the SSR client's `getUser()` and the specific operation has been explicitly authorized (e.g., the matching engine writing relationships that join two different Analysts' reports, or the seed script loading synthetic data). No code path exposes the service-role key to the browser.
- The `SUPABASE_SERVICE_ROLE_KEY` is never exposed to the browser and never referenced in any Client Component module graph.

---

## Components and Interfaces

### Server Action: `submitReport`

```typescript
interface SubmitReportInput {
  title: string;           // required
  description: string;     // required
  manualUrls?: string[];
  manualPhones?: string[];
  // File bytes never pass through the Server Action (Vercel request-body limits);
  // only claims are sent, and they are re-verified against the uploaded bytes.
  evidenceManifests?: { name: string; type: string; size: number }[];
}

interface SubmitReportOutput {
  reportId: string;
  extractedIndicators: IndicatorRecord[];
  extractionError?: string;   // set when AI call fails; report still saved
}
```

### Extraction Provider Interface

The AI provider is behind a replaceable interface; the concrete model identifier comes from env (no hard-coded model versions):

```
EXTRACTION_PROVIDER=openai          # or 'anthropic'
EXTRACTION_MODEL=gpt-4o-2024-11-20  # any supported model id
SUMMARY_PROVIDER=openai
SUMMARY_MODEL=gpt-4o-2024-11-20
AI_API_KEY=...
AI_API_BASE_URL=...
```

```typescript
interface ExtractionProvider {
  // text extraction over report + evidence text
  extractIndicators(
    request: ExtractionRequest
  ): Promise<IndicatorExtractionResult[]>;
  // Multimodal image extraction: sends the image to the provider's
  // vision-capable model as a base64 image part and receives
  // transcribed/derived text, which is then fed through the same
  // extraction prompt. This is a VLM (vision-language model) call,
  // NOT classic OCR — no separate OCR engine is used in the MVP.
  extractTextFromImage(
    file: { base64: string; mimeType: string }
  ): Promise<string>;
}

interface SummaryProvider {
  generateInvestigationSummary(
    input: GenerateReportInput
  ): Promise<GeneratedReport>;
}
```

The concrete implementation (e.g., `OpenAIExtractionProvider`) is selected by `EXTRACTION_PROVIDER` in a factory (`lib/extraction/providerFactory.ts`); switching providers requires no changes outside the factory.

### AI Indicator Extraction (Task 5)

**Configuration (lazy, no fallbacks).** `readExtractionConfig` reads `EXTRACTION_PROVIDER` (currently `openai` only; other values return "not supported"), `EXTRACTION_MODEL` (no default — a missing model is a configuration error, never a silent fallback), `AI_API_KEY` (server-only) and optional `AI_API_BASE_URL` (https; defaults to the provider's public endpoint). It runs when the provider is created and again on every provider call. Missing configuration produces a descriptive message (e.g. "EXTRACTION_MODEL is not configured — set it to enable AI extraction") recorded on the report; the application, evidence upload and manual indicator entry keep working.

**Provider calls.** `OpenAIExtractionProvider` calls the Chat Completions HTTP API with `fetch` (no SDK), a hard timeout (30 s; 20 s for image transcription inside the report-level run) and never throws: failures are returned as `{ success: false, kind, error }` with safe messages (no provider bodies or keys). `extractIndicators` uses strict JSON-schema structured output whose `source` enum lists only the sources actually sent (`report`, `evidence_<n>`). `extractTextFromImage` sends the image as a base64 data URL to the vision-capable model (VLM transcription, not OCR). Source text is untrusted; the prompts say so.

**Validation before persistence.** The response is validated again locally (`lib/extraction/indicatorValidation.ts`): exact schema (no extra keys), the five types, confidence in [0, 1], at most 200 indicators, known source ids, non-blank values without control characters, and **grounding** — a value must literally appear (case/whitespace-insensitive; leading `@` / URL scheme tolerated) in the source it cites, otherwise it is dropped. Confidence is extraction certainty only; it is never presented as evidence of fraud.

**Evidence text.** Derived text is stored in `evidence_files.extracted_text` (≤ 50,000 characters): TXT/CSV/PDF during finalization as before, and images transcribed once during finalization when AI is configured. The report-level run completes any missing text within a 20-second budget (pending files, failed image transcriptions, and evidence accepted before `extracted_text` existed), re-reading the verified copy from the `evidence` bucket and checking its SHA-256 first.

**Report-level run** (`lib/extraction/reportExtraction.ts`; owner-only via `extractReportIndicators` Server Action and `POST /api/extract/retry/[reportId]`): (1) `record_report_manual_indicators` converts the report's manual URLs/phones into `manual_entry` indicators of the author; (2) configuration check; (3) evidence text completion; (4) one `extractIndicators` call over report title + description and stored evidence texts; (5) `record_ai_indicators`; (6) `scam_reports.extraction_status` = `succeeded` or `failed` with a safe `extraction_error` (Requirement 2.5). Failures never delete or alter stored data. The client starts the run after report submission / Add evidence; the report page offers Run/Retry. The retry route requires a same-origin `Origin` header (route handlers have no built-in CSRF protection) before `getUser()` + report-owner authorization.

**Persistence and idempotency.** All indicator writes go through service-role-only `SECURITY DEFINER` functions that re-check report ownership in the same transaction:

| Function | Purpose |
|---|---|
| `record_ai_indicators(report, model, rows)` | AI indicators: `extraction_method` = `extraction_model_id` = the model id, `original_extraction_value` = raw value, `normalization_rule = 'pending_normalization'`, `normalized_value` NULL, `corroboration_level = 'unverified'`, `review_status` = `flagged` iff confidence < 0.5 (Property 11). Atomic per batch |
| `record_report_manual_indicators(report)` | Report-form URLs/phones → `manual_entry` indicators (author, report submission time) |
| `add_manual_indicator(report, analyst, type, value, evidence?)` | Analyst manual entry (Requirement 2.8); audited (`add_manual_indicator`) |
| `edit_indicator(indicator, analyst, value)` | Correction (Requirement 2.6): new `raw_value`, original retained (immutable), normalization reset to pending, `review_status = 'reviewed'`; audited with before/after state. Relationship re-evaluation is wired in Task 7.2 |

A unique index on `(report_id, coalesce(evidence_file_id, <nil uuid>), indicator_type, original_extraction_value)` for all non-seed indicators makes every insert `ON CONFLICT DO NOTHING`: retries, concurrent runs, model changes and AI copies of manually entered values never create duplicates.

**Rate limiting.** Paid AI extraction runs (the Server Action and the retry endpoint share one entry point) are limited server-side to **3 per report per 10 minutes** and **20 per analyst per hour**. `consume_ai_extraction_quota` (service-role-only, `SECURITY DEFINER`) runs after `getUser()` and the report-owner check: it re-checks ownership, locks the report row (`FOR NO KEY UPDATE`) and then a per-analyst transaction advisory lock — always in that order, so concurrent requests cannot both take the last slot and cannot deadlock — counts recent runs in `ai_extraction_requests` (RLS on, no grants; operational data, pruned per analyst after a day) and records the run only when allowed. Refusals return a friendly message with a retry time (HTTP 429 + `Retry-After` from the retry endpoint); refused requests are not recorded. Quota is consumed only when AI is configured, and a failed quota check fails closed (no paid call). Image transcription during evidence finalization is bounded by the ten-file limit instead.

**Pending normalization.** Until the Task 6 normalizer runs, `normalized_value` is NULL with `normalization_rule = 'pending_normalization'` (allowed by `indicators_unnormalized_must_be_flagged_or_pending`; `indicators_pending_normalization_has_no_value` forbids a value with that rule). NULL values never match (partial index, relationship consistency trigger).

### Evidence Processing Pipeline

Per-type processing before indicator extraction:

| MIME type | Pipeline |
|---|---|
| `text/plain`, `text/csv` | Direct text extraction: file body decoded as UTF-8 and passed as `textContent` |
| `application/pdf` | Server-side PDF text extraction via `unpdf` (`extractText`), which reads the PDF text layer |
| `image/png`, `image/jpeg`, `image/gif` | Routed to the AI provider's multimodal **vision capability** (VLM): image is base64-encoded and sent as an image part; the model returns transcribed/derived text, which then goes through the same indicator-extraction prompt |

**File validation (before acceptance as evidence, Requirement 15.4):**

1. Magic-byte/MIME allowlist: the file's leading bytes are sniffed (PNG/JPEG/GIF signatures, `%PDF-` prefix, plain-text heuristic) and must match the declared MIME type; the allowlist is `image/png`, `image/jpeg`, `image/gif`, `application/pdf`, `text/plain`, `text/csv`.
2. Size limit: 10 MB per file, 10 files per report.
3. On validation failure: the file is rejected with a descriptive error and its quarantined bytes are deleted; other files in the same batch are unaffected.

Validation runs on the server against the **actual uploaded bytes** (downloaded from quarantine), never against browser claims. The browser also runs the same checks first, for fast feedback only.

### Evidence Upload Lifecycle (direct-to-Storage, Vercel-compatible)

Evidence bytes never pass through a Vercel Function request body. Two private buckets separate **uploaded bytes** from **accepted evidence**:

| Bucket | Holds | Analyst (user-key) access | Written by | Read by |
|---|---|---|---|---|
| `evidence-uploads` (quarantine) | Unverified bytes, one object per reservation | None (restrictive policy) | Browser, only via a signed upload token for one server-chosen path | Service role (finalization, cleanup) |
| `evidence` | Verified evidence only | None (restrictive policy) | Service role during finalization | 60-second signed download URLs, issued only for paths referenced by an `evidence_files` row the requesting Analyst can read |

An object in `evidence` without an `evidence_files` row is **never** treated as evidence: download URLs are issued only from metadata rows, and such objects are cleanup candidates.

**Reservations (`evidence_upload_reservations`).** One row per authorized upload: report, Analyst (from `getUser()`), server-generated `upload_path` (`<reportId>/<uuid>.<ext>`, identical key in both buckets), sanitized original filename, declared MIME type, claimed size, status, lease, `expires_at` (15 minutes). RLS enabled; no user-key grants; the service role may only `SELECT` — every write goes through `SECURITY DEFINER`, `search_path=''` functions executable only by `service_role`:

| Function | Transition | Conditions |
|---|---|---|
| `reserve_evidence_upload` | → `pending` | Caller owns the report; capacity trigger: locks the report `FOR NO KEY UPDATE`, rejects when accepted evidence + unexpired `pending` + `processing` with a live lease ≥ 10 |
| `cancel_evidence_upload` | `pending` → `rejected` | Caller owns the reservation (browser upload failed or token could not be issued) |
| `claim_evidence_upload` | `pending` → `processing` | Caller owns it and `now() < expires_at`; issues a fresh `lease_id` (fencing token) and `processing_until = now() + 5 min`. Re-calls report `finalized` (idempotent), `in_progress`, `rejected` or `expired` |
| `release_evidence_upload` | `processing` → `pending` | Matching lease, not yet expired (object not uploaded yet — browser may retry) |
| `finalize_evidence_upload` | `processing` → `finalized` | Matching, unexpired lease; MIME/size equal the claims; inserts `evidence_files` in the **same transaction** (the unchanged ten-file trigger is the final authority) |
| `reject_evidence_upload` | `processing` → `rejected` | Matching lease. Returns the resulting status so callers delete objects only when it is not `finalized` |
| `expire_evidence_uploads` | `pending`/`processing` → `expired` | `expires_at` or `processing_until` passed; `FOR UPDATE SKIP LOCKED` |

`finalized`, `rejected` and `expired` are terminal: a `BEFORE UPDATE` trigger permits only the transitions above and makes identity columns immutable, so an expired or rejected reservation can never be claimed or finalized again. Lock order — finalize: reservation row → report row (ten-file trigger); reserve: report row → new reservation row; expire: reservation rows with `SKIP LOCKED` — has no cycle. Duplicate evidence rows are impossible (`evidence_files.storage_path` UNIQUE, `evidence_file_id` UNIQUE, status check under row lock).

**Finalization (Server Action, `maxDuration = 60`, lease 5 minutes so a Vercel Function can never outlive its lease):** `getUser()` → claim → inspect the quarantined object (`info()`; missing → release) → download bytes → size must equal the claim and be ≤ 10 MB → `validateEvidenceFile` (magic bytes; detected type must equal the declared type) → SHA-256 → upload the verified bytes to `evidence` at the same key with the **detected** content type (`upsert: false`) → `finalize_evidence_upload` → delete the quarantine object → text extraction (unchanged pipeline). On any failure after the claim: `reject_evidence_upload`, then delete the quarantine object and the `evidence` key **only if the returned status is not `finalized`** (a lost response from a committed finalize can therefore never delete accepted evidence). A crashed worker leaves `processing`; once the lease lapses the reservation becomes `expired` and cleanup removes its objects.

**Signed upload tokens** are bearer credentials for one path in `evidence-uploads`, created with `upsert: false`, returned only to the authenticated report owner, never stored or logged. Supabase fixes their lifetime (≈ 2 hours, not configurable from the SDK); the 15-minute reservation is what bounds finalization, so a late upload with an old token can create a quarantine object but never evidence.

**Cleanup (Vercel Cron, `GET /api/cron/evidence-cleanup`, `0 2 * * *` on the Hobby plan; `*/15 * * * *` on Pro).** Authenticated by `CRON_SECRET` (constant-time comparison; fails closed when unset). Within a ~45-second budget it: (1) expires overdue reservations and lapsed leases in batches; (2) deletes quarantine objects older than 2 minutes with **no active reservation** — this catches expired uploads, rejected uploads, finalization leftovers and late uploads made with still-valid tokens; (3) deletes `evidence` objects older than 1 hour with **no `evidence_files` row and no non-terminal reservation** (failed moves/inserts, crashed workers). Finalized evidence is never a candidate. Candidates are listed by service-role-only SQL functions over `storage.objects` (read-only) in keyset pages of 100. Each bucket sweep resumes from a cursor persisted in `evidence_cleanup_progress` (service-role-only functions `get_cleanup_cursor` / `set_cleanup_cursor`) and wraps around, so every object is visited within a bounded number of runs even when a run exhausts its budget; a failed delete batch is logged, the cursor moves past it, and it is retried on the next pass. Objects are deleted through the Storage API, and only objects actually deleted are counted. (4) It recovers text extraction for accepted TXT/CSV/PDF evidence still `pending` after 10 minutes (e.g. a worker that died after the finalize commit): it re-reads the verified copy from `evidence`, checks its SHA-256 against `content_hash` (mismatch or missing object → `failed` with a reason), and records the result with a conditional update `WHERE extraction_status = 'pending'`, so repeated or concurrent recovery is idempotent. The report owner can trigger the same recovery from the report page. Every step is idempotent. The same expiry also runs lazily at authorization and finalization, so capacity is freed even between cron runs. The response contains counts only.

**Ten-file limit — concurrency-safe enforcement (Task 4).** An application-only "count then insert" check races: two concurrent submissions for the same report can both read 9 and both insert. The limit is therefore enforced inside the database transaction that creates the `evidence_files` row, serialized per report:

- A `BEFORE INSERT` trigger on `evidence_files` (in a Task 4 migration, `gsin_private` schema, `SECURITY INVOKER`, `search_path = ''`) first takes a row lock on the parent report — `SELECT 1 FROM public.scam_reports WHERE id = NEW.report_id FOR NO KEY UPDATE` — then counts that report's `evidence_files` rows and raises `check_violation` when the count is already 10. `FOR NO KEY UPDATE` serializes concurrent evidence inserts for the *same* report only, without blocking foreign-key `KEY SHARE` locks or other reports. Under READ COMMITTED the count statement runs after the lock is granted, so it sees every row committed by the previous lock holder.
- Because the rule lives in a trigger, it applies to every writer (Server Action, retry, seed script) and cannot be bypassed by a code path that forgets the check. The Server Action still pre-checks the count for a friendly error message, but the trigger is the authority.
- Ordering with Storage: the verified object is written to the `evidence` bucket first, then the metadata row is inserted by `finalize_evidence_upload`; if the insert is rejected (limit reached or any constraint), the reservation is rejected and the object is deleted. A metadata row never points at a missing object; an unreferenced object is never evidence and is removed by cleanup.
- Reservations add an earlier, advisory capacity check (accepted + active reservations ≤ 10) so Analysts are told before uploading; the `evidence_files` trigger above remains unchanged and is the final authority.

**Content hashing (corroboration independence):** every accepted evidence file gets a SHA-256 `content_hash` computed by the server from the actual uploaded bytes during finalization. Two files with identical content hashes are the **same source** for independence purposes, regardless of filename, report, or Analyst (see Corroboration and Independence below).

**Extraction failure handling:** if a file's text extraction fails (corrupt PDF, unsupported encoding, provider error), the evidence file record is still retained with `extraction_status = 'failed'` and a recorded `extraction_error`; indicator extraction is skipped for that file and the report submission continues for other evidence. The Analyst sees a per-file error in the review UI and can retry. A report whose entire extraction fails keeps all report/evidence data (Requirement 2.5) with `extraction_status = 'failed'` at report level.

**Provenance per file:** each `evidence_files` row records `report_id`, `storage_path`, `mime_type`, `size_bytes`, `content_hash`, `extraction_status`, and `extraction_error`; every indicator extracted from it references `evidence_file_id`.

### Extraction Request Types

```typescript
interface ExtractionRequest {
  reportId: string;
  reportText: string;        // title + description
  evidenceTexts: EvidenceText[];
}

interface EvidenceText {
  evidenceFileId: string;
  fileName: string;
  textContent: string;       // direct text, unpdf output, or VLM-transcribed text
  extractionPath: "direct_text" | "pdf_text_layer" | "vlm_image";
}

interface IndicatorExtractionResult {
  indicatorType: IndicatorType;
  rawValue: string;
  confidence: number;        // 0–1; < 0.5 → unverified / flagged
  evidenceFileId: string | null;
  extractionModelId: string;  // value of env EXTRACTION_MODEL
}

type IndicatorType =
  | "url"
  | "phone_number"
  | "social_media_account"
  | "company_identity"
  | "crypto_wallet_address";
```

### Normalization Engine Interface

Phone numbers are parsed, validated, and formatted to E.164 with `libphonenumber-js`:

- `parsePhoneNumberWithError(value, { defaultCountry })` parses a wide range of human formats (`+1 (555) 014-7`, `+44 20 5555 0198`, `+1-555-0147`).
- `isValid()` checks the number against libphonenumber's metadata rules for its region (valid length, prefix, and number type).
- `.number` returns the canonical E.164 string (e.g., `+15550147`).
- **Scope caveat:** format validation only confirms a syntactically valid number per regional numbering rules; it does not confirm the number is real, assigned, or in service.

```typescript
import { parsePhoneNumberWithError } from "libphonenumber-js";

interface NormalizationResult {
  normalizedValue: string;
  normalizationRule: string; // e.g. "url_canonicalization_v1", "phone_e164_libphonenumber_v1"
}

function normalizeIndicator(
  type: IndicatorType,
  rawValue: string
): NormalizationResult | null; // null when unparseable/invalid
```

Unparseable phone numbers are stored as raw indicators with `review_status = 'flagged'` and do not participate in matching. Such rows keep `raw_value` and `original_extraction_value`, store `normalized_value = NULL`, and record the attempted rule in `normalization_rule` (e.g. `phone_e164_libphonenumber_v1`). The database enforces that a NULL `normalized_value` is always `flagged`, that `normalized_value` is never a blank string, and that no relationship can reference an indicator without a normalized value.

**Normalization rules (Task 6, `lib/normalization/normalizeIndicator.ts`).** Deterministic and idempotent (`normalize(normalize(x)) = normalize(x)`); every result records a versioned rule id. "Pass-through" for social/company/crypto is implemented as conservative, identity-preserving canonicalization — only differences that never distinguish two real identifiers are removed, so equivalent values written differently still match:

| Type | Rule id | Canonical form | Unparseable (→ `normalized_value` NULL, flagged) |
|---|---|---|---|
| url | `url_canonicalization_v1` | Scheme and host lower-cased (IDN → punycode, trailing dot removed); default ports dropped; credentials and fragment dropped; tracking parameters (`utm_*`, `fbclid`, `gclid`, `msclkid`, …) removed; remaining query parameters sorted; path case, trailing slashes and non-default ports kept. Scheme-less values are read as `https://` | Non-http(s) schemes, whitespace, single-label hosts, malformed URLs |
| phone_number | `phone_e164_libphonenumber_v1` | E.164 via `libphonenumber-js` (full "max" metadata): `parsePhoneNumberWithError` + `isValid()` + `.number`. International format required — no default country is assumed | Not parseable or not valid for its region. Validity is syntactic only; it does not prove a number is assigned or in service |
| social_media_account | `social_handle_casefold_v1` | NFKC, whitespace collapsed, case-folded, leading `@` removed | Empty after folding |
| company_identity | `company_name_casefold_v1` | NFKC, whitespace collapsed, case-folded; punctuation kept | Empty after folding |
| crypto_wallet_address | `crypto_evm_lowercase_v1` / `crypto_bech32_lowercase_v1` / `crypto_passthrough_v1` | Whitespace removed; EVM (`0x` + 40 hex) and single-case bech32 are lower-cased (case-insensitive formats); everything else (e.g. Base58) passed through exactly — case-sensitive | Empty |

**Applying results.** The engine runs on the server after AI extraction (all of the report's `pending_normalization` indicators, also when AI is unavailable), after manual entry and after an Analyst correction. Results are written only through `apply_indicator_normalization` (service-role-only `SECURITY DEFINER`): under a row lock it applies the result only if `raw_value` still equals the value that was normalized (otherwise `stale` — a concurrent correction always wins), changes only `normalized_value`, `normalization_rule` and — for unparseable values — `review_status = 'flagged'`, never clears an existing flag (e.g. low confidence), skips seed indicators and is a no-op when re-applied. `raw_value`, `original_extraction_value` and all provenance columns are untouched. **Task 7.2 integration point:** an apply result of `normalized` or `flagged` means `normalized_value` may have changed; relationship re-evaluation (see "Relationship revalidation after indicator correction") must run for that indicator at exactly that point in `lib/normalization/normalizationService.ts` (both `normalizePendingIndicators` and `normalizeIndicatorById`). Task 6 itself creates and changes no relationships.

**Seed phone numbers (resolved in Task 11).** The originally designed seed numbers (`+1 555 0147`, `+44 1632 960123`) fail `isValid()` with `libphonenumber-js` 1.13.17 (`max` metadata) — the first has too few digits, and the 01632 drama range is not in the library's valid ranges (nor is Ofcom's mobile drama range 07700 900xxx). The normalization rules are unchanged; the seed uses numbers that are both officially reserved for fiction and valid under the production rules — see "Seed Script Design".

### Matching Engine Interface

```typescript
interface MatchResult {
  relationshipType: "exact_match" | "similarity_lead";
  reportAId: string;
  reportBId: string;
  indicatorAId: string;
  indicatorBId: string;
  sharedNormalizedValue: string;
  similarityScore: number;    // 1.0 for exact_match
  normalizationRule: string;
  similarityAlgorithm: string | null; // null for exact_match
}

function runMatching(newReportId: string): Promise<MatchResult[]>;
```

### Independence Checker Interface

Independence requires **all** of the following, and each condition is necessary but none alone is sufficient:

1. Different Analysts authored the supporting indicators' reports (`analyst_a ≠ analyst_b`).
2. The supporting indicators derive from different evidence files (`evidence_file_a ≠ evidence_file_b`).
3. **The two evidence files are not content-duplicates:** `content_hash_a ≠ content_hash_b` (SHA-256 computed at upload). Identical bytes under different filenames count as ONE source.

A failed independence check records a reason:

- `same_analyst` — both indicators' reports were authored by the same Analyst.
- `same_evidence_file` — both indicators derive from the same evidence file.
- `duplicate_evidence_content` — the two evidence files have identical content hashes.

```typescript
interface IndependenceCheckResult {
  isIndependent: boolean;
  reason?: "same_analyst" | "same_evidence_file" | "duplicate_evidence_content";
}

function checkIndependence(
  indicatorAId: string,
  indicatorBId: string
): Promise<IndependenceCheckResult>;
```

**Corroboration escalation rule:** an indicator may only reach `corroborated` when `corroborated` support consists of at least two independent sources per the three conditions above, and **only `exact_match` evidence counts toward corroboration**. `similarity_lead` relationships never establish corroboration of anything — they are potential leads only and carry no automated confidence. `human-reviewed` is a separate status reachable only by an explicit Analyst action; the system never sets it automatically.

### Investigation Graph (Task 10)

- *Data (10.1, `lib/graph/`).* `/graph` is a server component: `requireAnalystForPage("/graph")` (getUser), then `loadGraphData` reads four listings with the Analyst's **RLS-scoped** SSR client — no service-role client and no privileged function. Selected columns are fixed (`GRAPH_COLUMNS`): report title/author/status, evidence **metadata** (id, file name, MIME type, size), indicator provenance and status, relationship provenance and status. Storage paths, extracted evidence text, report narratives, content hashes and audit history are not read. MVP limits per listing (300 reports, 3,000 indicators / relationships / evidence rows) mark the graph as truncated. `supabase/verify/task10_graph_reads.sql` proves the exact column lists are readable by `authenticated` (including other Analysts' reports) and not by `anon`.
- *Model.* Nodes: one per report (`report:<id>`) and one per indicator (`indicator:<id>`, styled by category). Edges: one per relationship between its two shared indicators (`rel:<id>`), plus non-selectable report → indicator membership edges.
- *Styling (10.2).* Category = colour **and** shape. `exact_match` solid, `similarity_lead` dashed and labelled "Potential lead <score>", `needs_review` dotted amber and labelled "Needs review" (never styled as a valid match; a lead or `needs_review` relationship never gets a corroborated / human-reviewed style). Indicators: flagged = dashed border; disputed = red halo; invalidated = faded with a red halo; corroborated = green ring; human-reviewed = white ring.
- *Interaction.* Single selection; the selected element is re-applied after every re-layout and after a data refresh (if it still exists); pan/zoom never change it. Layouts run without animation. Force-directed (`cose`, 250 iterations) is O(n²) per iteration — ~0.1–0.5 s for the MVP dataset but seconds for hundreds of nodes — so graphs above 150 nodes open with the concentric layout (force-directed remains selectable).
- *Detail panel (10.3).* Report: title (link), author, statuses, every evidence file. Indicator: raw/normalized value and rule, corroboration level, review status, extraction provenance, source report, its evidence file. Relationship: type, shared value, match method (rule, or algorithm + score), discovery time, corroboration level and review status, both shared indicators with their source reports and evidence; similarity leads carry "Potential Lead — not a confirmed match." and `needs_review` relationships state they are not counted as evidence. Evidence opens only through the existing `EvidenceViewer` → `getEvidenceSignedUrl` flow (60-second signed URL on demand).

### Investigation Dashboard (Task 13)

- *Data (13.1).* `/dashboard` (server component): `requireAnalystForPage("/dashboard")`, then `loadDashboard` (`lib/dashboard/`) reads reports, indicators and relationships with the Analyst's **RLS-scoped** client — no service-role client. Its columns are a subset of the graph listings proven readable in `task10_graph_reads.sql` (enforced by a unit test); no evidence, narratives or audit data. It does not import graph code (secondary features stay isolated from the MVP core). Sections: all reports (newest first; author, statuses, number of linked reports, link to the report page), the 10 most recently discovered relationships (exact match / "Potential lead (score) — not a confirmed match" / "Needs review — not counted as evidence", both report links), and indicators grouped by corroboration level (corroborated, human-reviewed, unverified, disputed, invalidated: count + first 8 with report links), plus links to `/graph`.
- *Report selection (13.2, approved rule).* 2–10 distinct readable reports, each linked to **another selected report** by a *linking* relationship: `review_status = 'active'` (not `needs_review`), exact match or similarity lead, and — the stricter reading applied — not disputed or invalidated by an Analyst. Connected groups of linked reports are offered as one-click selections. The rule (`validateSelection`) runs in the browser for feedback and again on the server.
- *Task 14 seam (approved).* "Generate investigation report" calls the Server Action `requestInvestigationReport` (`app/investigations/actions.ts`): validates the input, `getUser()`, re-reads the selected reports and their relationships through RLS, re-applies the rule, and — until Task 14 implements generation — answers a valid selection with "Investigation report generation is not available yet." No AI call, no service-role client, nothing persisted.

### Investigation Report Generator Interface

```typescript
interface GenerateReportInput {
  reportIds: string[];
  analystId: string;
}

interface GeneratedReport {
  title: string;
  summary: string;
  citedIndicators: string[];   // indicator IDs mentioned in summary
  citedSourceReports: string[];
  disclaimer: string;          // "leads, not legal determinations" (Req 10.2)
}

// Uses the SummaryProvider selected via env (SUMMARY_PROVIDER / SUMMARY_MODEL).
// Throws CitationValidationError if AI summary lacks citations.
function generateInvestigationReport(
  input: GenerateReportInput
): Promise<GeneratedReport>;
```

### Investigation Report Generation as implemented (Task 14, `lib/investigation/`)

- *Flow.* `requestInvestigationReport` (Server Action; the dashboard page sets `maxDuration = 60`): (1) input check, `getUser()`, then `loadInvestigationContext` reads the selected reports, the relationships **between them** and the indicators those relationships connect through the Analyst's **RLS** client and re-applies the Task 13.2 selection rule; (2) duplicate guard — an identical selection generated by the same Analyst in the last two minutes returns that report without another AI call; (3) `getSummaryProvider()` + `generateInvestigationReport` (citation rule, then wording guardrail); (4) only then `withAuthorizedAdmin` (`getUser()` again, same Analyst) → service-role `record_investigation_report`. Any failure returns an error and persists nothing. On success the dashboard opens `/investigations/[id]`.
- *SummaryProvider.* `readSummaryConfig` reads `SUMMARY_PROVIDER` (`openai` only), `SUMMARY_MODEL` (no default), the shared server-only `AI_API_KEY` and optional `AI_API_BASE_URL` (https) lazily — at provider creation and on every call — with descriptive errors ("SUMMARY_MODEL is not configured — set it to enable report generation."). `OpenAISummaryProvider` calls Chat Completions directly (no SDK) with a 40-second timeout and strict JSON-schema output `{title, summary}`, validated again locally (one-line title ≤ 200 chars, summary 40–20,000 chars, no extra keys). Timeouts, network/HTTP errors, refusals and malformed output become safe messages; provider bodies and keys are never echoed.
- *Grounding.* The model receives only the selected reports (title, description truncated to 1,500 characters, submission date, "requesting / another Analyst" — no identities), the relationships between them and their indicators, each with an explicit status: EXACT MATCH, POTENTIAL LEAD (unconfirmed), NEEDS REVIEW / DISPUTED / INVALIDATED (not evidence), and indicator corroboration levels. The instructions require citations, forbid accusations and overstated certainty, and treat all report content as untrusted data (prompt-injection defence).
- *Citation rule (Property 12) + integrity rule.* Blocked unless every requested report is cited and at least one **shared** indicator (an endpoint of a linking relationship between the selected reports) is cited. Additionally, a marker naming anything not supplied to the model is a fabricated citation and blocks generation; Property 12's "iff" is therefore stated over summaries whose markers reference supplied items (property-tested). Blocked generations show the design's message and persist nothing.
- *Wording guardrail (heuristic).* Summaries or titles asserting guilt, conviction, labelling a party a criminal / scammer / fraudster, asserting a party committed a crime, or claiming a "confirmed match/connection/identity" or proof are blocked. It complements, not replaces, Analyst review.
- *Disclaimer.* Fixed system text (`INVESTIGATION_DISCLAIMER`), never AI text: findings are investigative leads, not legal determinations; no automated accusation of criminal activity; exact matches are identical values, leads are unconfirmed, relationships under review are not evidence. Stored in `investigation_reports.disclaimer` (CHECK: non-blank) and shown first in the view and download.
- *Persistence (migration `20261203120000_investigation_reports.sql`).* `record_investigation_report` (service-role-only `SECURITY DEFINER`, the only writer) re-validates in one transaction: 2–10 distinct existing reports, each linked by an active, non-disputed, non-invalidated relationship; the citation markers re-extracted **from the stored summary text** equal the cited id lists; every report cited; every cited indicator belongs to a selected report; ≥ 1 shared indicator cited. It then inserts the report (`created_by_analyst_id` = the authenticated Analyst), its `investigation_report_sources` rows and an `analyst_audit_log` entry (`generate_investigation_report`, source ids, cited-indicator count, summary model id). Duplicates: under a transaction-scoped advisory lock per (Analyst, source set), the same source set from the same Analyst within two minutes returns `{status: 'duplicate'}` with the existing id (race-tested; a mutant without the lock is detected). Tables, constraints, RLS and grants are unchanged: all Analysts read reports (shared intelligence); nobody but the service role writes.
- *View and download (14.2).* `/investigations/[id]` (getUser + RLS read): title, author, generation time, disclaimer first, summary rendered as plain text with citation markers resolved to source-report links / indicator values (unresolvable markers are shown as "unresolved", never dropped), source reports, cited indicators with their **current** corroboration status, and the **current** status of every relationship between the sources (leads unconfirmed, needs_review not evidence), plus links back to the dashboard, the reports and the graph. `GET /investigations/[id]/download` returns the same content as Markdown (`text/markdown`, attachment, `no-store`, references `[R1]` / `[I1]`), 401 without a session, 404 for unknown ids.
- *Limits.* No per-Analyst rate limit on generation beyond the duplicate guard; reports are not versioned or deletable in the UI; status sections reflect the current database state, while the summary text is as generated.

### Citation Validation Rule

Before persisting or returning an Investigation Report, `reportGenerator.ts` performs a citation check:

1. The AI prompt instructs the model to include `[[indicator:<id>]]` and `[[report:<id>]]` citation markers in the summary text.
2. After receiving the AI response, the generator extracts all citation markers with a regex.
3. If the extracted set is empty, or if any `reportId` from `input.reportIds` is absent from the citations, `CitationValidationError` is thrown and generation is blocked (Requirement 7.3).
4. The error message is propagated to the Analyst UI.

---

## Data Models

### Entity Relationship Diagram

```mermaid
erDiagram
    analysts {
        uuid id PK
        text email
        timestamptz created_at
    }

    scam_reports {
        uuid id PK
        uuid analyst_id FK
        text title
        text description
        text status
        timestamptz created_at
        timestamptz updated_at
    }

    evidence_files {
        uuid id PK
        uuid report_id FK
        text file_name
        text storage_path
        text mime_type
        int size_bytes
        text content_hash
        text extraction_status
        text extraction_error
        timestamptz uploaded_at
    }

    indicators {
        uuid id PK
        uuid report_id FK
        uuid evidence_file_id FK
        text indicator_type
        text raw_value
        text normalized_value
        text normalization_rule
        text extraction_method
        text extraction_model_id
        uuid extracted_by_analyst_id FK
        timestamptz extraction_timestamp
        text review_status
        text corroboration_level
        float confidence_score
        timestamptz created_at
        timestamptz updated_at
    }

    relationships {
        uuid id PK
        uuid report_a_id FK
        uuid report_b_id FK
        uuid indicator_a_id FK
        uuid indicator_b_id FK
        text relationship_type
        text shared_normalized_value
        float similarity_score
        text normalization_rule
        text similarity_algorithm
        timestamptz discovery_timestamp
        text review_status
        text corroboration_level
    }

    indicator_corroboration_evidence {
        uuid id PK
        uuid indicator_id FK
        uuid supporting_indicator_id FK
        boolean is_independent
        text independence_failure_reason
        timestamptz recorded_at
    }

    analyst_audit_log {
        uuid id PK
        uuid analyst_id FK
        text action_type
        text target_table
        uuid target_id
        jsonb before_state
        jsonb after_state
        timestamptz performed_at
    }

    investigation_reports {
        uuid id PK
        uuid created_by_analyst_id FK
        text title
        text summary_text
        jsonb cited_indicator_ids
        jsonb cited_report_ids
        text disclaimer
        timestamptz generated_at
    }

    investigation_report_sources {
        uuid investigation_report_id FK
        uuid scam_report_id FK
    }

    scam_reports ||--o{ evidence_files : "has"
    scam_reports ||--o{ indicators : "produces"
    evidence_files ||--o{ indicators : "source of"
    analysts ||--o{ scam_reports : "authors"
    analysts ||--o{ indicators : "enters manually"
    indicators ||--o{ indicator_corroboration_evidence : "supported by"
    scam_reports ||--o{ relationships : "report_a"
    scam_reports ||--o{ relationships : "report_b"
    indicators ||--o{ relationships : "indicator_a"
    indicators ||--o{ relationships : "indicator_b"
    analysts ||--o{ analyst_audit_log : "performs"
    investigation_reports ||--o{ investigation_report_sources : "covers"
    scam_reports ||--o{ investigation_report_sources : "included in"
```

### PostgreSQL DDL (key tables)

```sql
-- Enum types
CREATE TYPE indicator_type_enum AS ENUM (
  'url', 'phone_number', 'social_media_account',
  'company_identity', 'crypto_wallet_address'
);

CREATE TYPE corroboration_level_enum AS ENUM (
  'unverified', 'corroborated', 'human-reviewed', 'disputed', 'invalidated'
);

CREATE TYPE relationship_type_enum AS ENUM ('exact_match', 'similarity_lead');

-- Core tables
CREATE TABLE scam_reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analyst_id        uuid NOT NULL REFERENCES auth.users(id),
  title             text NOT NULL,
  description       text NOT NULL,
  status            text NOT NULL DEFAULT 'active',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE evidence_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id    uuid NOT NULL REFERENCES scam_reports(id) ON DELETE RESTRICT,
  file_name    text NOT NULL,
  storage_path text NOT NULL,
  mime_type    text,
  size_bytes   int,
  content_hash text NOT NULL,          -- SHA-256, computed at upload
  extraction_status text NOT NULL DEFAULT 'pending',  -- pending|succeeded|failed
  extraction_error text,
  uploaded_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX evidence_files_content_hash_idx ON evidence_files (content_hash);

CREATE TABLE indicators (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id                 uuid NOT NULL REFERENCES scam_reports(id) ON DELETE RESTRICT,
  evidence_file_id          uuid REFERENCES evidence_files(id),
  indicator_type            indicator_type_enum NOT NULL,
  raw_value                 text NOT NULL,
  normalized_value          text,           -- NULL when unparseable ('flagged') or while normalization is pending (normalization_rule = 'pending_normalization')
  normalization_rule        text NOT NULL,  -- rule applied, or attempted when normalization failed
  extraction_method         text NOT NULL,  -- AI model ID or 'manual_entry'
  extraction_model_id       text,           -- NULL for manual entry
  extracted_by_analyst_id   uuid REFERENCES auth.users(id),
  extraction_timestamp      timestamptz NOT NULL DEFAULT now(),
  review_status             text NOT NULL DEFAULT 'pending',
  corroboration_level       corroboration_level_enum NOT NULL DEFAULT 'unverified',
  confidence_score          float,
  original_extraction_value text,          -- preserved when Analyst edits
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE relationships (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_a_id           uuid NOT NULL REFERENCES scam_reports(id),
  report_b_id           uuid NOT NULL REFERENCES scam_reports(id),
  indicator_a_id        uuid NOT NULL REFERENCES indicators(id),
  indicator_b_id        uuid NOT NULL REFERENCES indicators(id),
  relationship_type     relationship_type_enum NOT NULL,
  shared_normalized_value text NOT NULL,
  similarity_score      float NOT NULL DEFAULT 1.0,
  normalization_rule    text,           -- required for both types (both compare normalized values)
  similarity_algorithm  text,           -- required for similarity_lead; NULL for exact_match
  discovery_timestamp   timestamptz NOT NULL DEFAULT now(),
  review_status         text NOT NULL DEFAULT 'active',
  corroboration_level   corroboration_level_enum NOT NULL DEFAULT 'unverified',

  -- (a) canonical ordering prevents duplicate pairs:
  -- report_a_id is always LEAST(a,b), report_b_id is always GREATEST(a,b)
  CONSTRAINT ordered_reports     CHECK (report_a_id < report_b_id),
  -- (c) no self-relationships
  CONSTRAINT different_reports   CHECK (report_a_id <> report_b_id),
  -- (d) normalization_rule is always required; similarity_algorithm is required for
  --     similarity_lead and must be NULL for exact_match (matches MatchResult above)
  CONSTRAINT metadata_completeness CHECK (
    (relationship_type = 'exact_match'    AND normalization_rule IS NOT NULL AND similarity_algorithm IS NULL) OR
    (relationship_type = 'similarity_lead' AND similarity_algorithm IS NOT NULL AND normalization_rule IS NOT NULL)
  )
);

-- (a) unique index on canonical report pair + shared indicator pair prevents duplicates
CREATE UNIQUE INDEX relationships_unique_pair
  ON relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id);

-- (b) Application-level transactional check in matchingEngine before INSERT:
--     validate that indicator_a.report_id = report_a_id AND indicator_b.report_id = report_b_id.
--     (Cannot be a FK-only DB constraint since it crosses table rows; enforced in service layer
--      and recorded in an integration test.)

-- (e) similarity_lead NEVER escalates corroboration; enforced in independenceChecker + application layer.
--     similarity_lead relationships hold corroboration_level = 'unverified' permanently by convention.

CREATE TABLE indicator_corroboration_evidence (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  indicator_id               uuid NOT NULL REFERENCES indicators(id),
  supporting_indicator_id    uuid NOT NULL REFERENCES indicators(id),
  is_independent             boolean NOT NULL,
  independence_failure_reason text,
  recorded_at                timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE analyst_audit_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analyst_id    uuid REFERENCES auth.users(id),
  action_type   text NOT NULL,  -- e.g. 'confirm_indicator', 'dispute_relationship'
  target_table  text NOT NULL,
  target_id     uuid NOT NULL,
  before_state  jsonb,
  after_state   jsonb,
  performed_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE investigation_reports (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by_analyst_id  uuid NOT NULL REFERENCES auth.users(id),
  title                  text NOT NULL,
  summary_text           text NOT NULL,
  cited_indicator_ids    jsonb NOT NULL DEFAULT '[]',
  cited_report_ids       jsonb NOT NULL DEFAULT '[]',
  disclaimer             text NOT NULL,
  generated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE investigation_report_sources (
  investigation_report_id uuid NOT NULL REFERENCES investigation_reports(id),
  scam_report_id          uuid NOT NULL REFERENCES scam_reports(id),
  PRIMARY KEY (investigation_report_id, scam_report_id)
);
```

### Provenance Integrity (Requirement 14.2)

**Immutable original extraction values.** `indicators.original_extraction_value` and `indicators.extraction_method` / `extraction_timestamp` / `extracted_by_analyst_id` are provenance fields. A BEFORE UPDATE trigger rejects any UPDATE that modifies these fields (only `raw_value` — the Analyst-corrected current value — `review_status`, and `corroboration_level` are mutable):

```sql
CREATE OR REPLACE FUNCTION protect_indicator_provenance()
RETURNS trigger AS $$
BEGIN
  IF NEW.original_extraction_value IS DISTINCT FROM OLD.original_extraction_value
     OR NEW.extraction_method IS DISTINCT FROM OLD.extraction_method
     OR NEW.extraction_timestamp IS DISTINCT FROM OLD.extraction_timestamp
     OR NEW.extracted_by_analyst_id IS DISTINCT FROM OLD.extracted_by_analyst_id
     OR NEW.extraction_model_id IS DISTINCT FROM OLD.extraction_model_id THEN
    RAISE EXCEPTION 'provenance fields are immutable';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER indicator_provenance_guard
  BEFORE UPDATE ON indicators
  FOR EACH ROW EXECUTE FUNCTION protect_indicator_provenance();
```

**Append-only audit.** `analyst_audit_log` supports INSERT and SELECT only; DELETE and UPDATE are rejected at the policy layer (below). Provenance-changing actions insert a NEW audit entry rather than rewriting an existing one.

**Transactional matching insert.** `matchingEngine.runMatching` wraps each relationship INSERT together with its indicator-membership validation in a single transaction (Supabase client `.insert()` preceded by a validation SELECT of both indicators' `report_id`); on any validation failure the whole match for that pair is discarded and logged, never partially committed.

**Relationship revalidation after indicator correction (Tasks 5.3 and 7.2).** The database validates a relationship against its indicators' normalized values only when the relationship is inserted. Analyst corrections (Task 5.3) may later change an indicator's `normalized_value`, including to or from `NULL`, so the application must re-evaluate relationships whenever that happens:

- Whenever an indicator's `normalized_value` changes, every existing relationship referencing that indicator (as `indicator_a_id` or `indicator_b_id`) is re-evaluated against the matching rules: exact_match requires both normalized values to be identical and equal to `shared_normalized_value`; similarity_lead requires both to be non-NULL, different, and still similar under the recorded `similarity_algorithm`.
- A relationship that no longer satisfies its rule must not remain presented as valid intelligence — in particular, never as a valid exact_match. It is moved into a review state via its mutable fields (`review_status`, and `corroboration_level` where the transition rules allow), for Analyst confirmation or invalidation; its immutable provenance columns are never rewritten and the row is never deleted. Any corroboration that relied on it is re-evaluated under the Corroboration Level Transition Rules.
- Every resulting state change is appended to `analyst_audit_log` with before/after state, attributed to the correcting Analyst (or `NULL` for a system process).
- Matching is then re-run for the corrected indicator. It is idempotent: the `relationships_unique_pair` index guarantees an indicator pair is never stored twice. Because relationship provenance is immutable, Task 7 must define how a stale row for a pair that matches again under new values is handled (for example, Analyst review restoring the active state, recorded in the audit log) without creating a duplicate.

**Matching engine as implemented (Task 7, `lib/matching/`, migration `20261202150000_matching_engine.sql`).**

- *Eligibility.* An indicator participates iff its `normalized_value` is non-NULL. Unparseable values (NULL, flagged) and indicators still `pending_normalization` (NULL) are excluded; low-confidence flagged indicators with a normalized value participate ("Flagged indicators still participate in matching"). Pairs within one report and pairs of different indicator types are never related.
- *exact_match:* identical normalized values of the same type; `similarity_score = 1.0`, `normalization_rule` = report A's indicator rule, `similarity_algorithm` NULL.
- *similarity_lead — `url_tld_subdomain_v1`* (`lib/matching/matchRules.ts`): URL pairs only. Both canonical URLs are split into scheme, port, path+query, registrable label (the label before the public suffix; a small built-in list of two-label suffixes such as `co.uk` is recognised), suffix and subdomain. A lead requires identical scheme, port, path+query and registrable label (plain LDH, ≥ 3 characters; IP hosts excluded) and a difference in suffix and/or subdomain. Scores: TLD only 0.9, subdomain only 0.8, both 0.7. Deterministic and symmetric; identical values are exact matches, never leads. `shared_normalized_value` records report A's value. A lead is a potential lead for Analyst review only — never corroboration and never confirmation of fraud or identity.
- *Recording.* `runMatching` proposes pairs and records each one only through `record_relationship` (service-role-only `SECURITY DEFINER`). In one transaction it locks both indicators (`FOR SHARE`, ascending id), independently re-reads their `report_id`, rejects the pair if either indicator does not belong to the report proposed for it (`ownership_mismatch`), or if the reports are the same, types differ, a value is NULL or the rule does not hold, orders the pair canonically and inserts with `ON CONFLICT DO NOTHING` on `relationships_unique_pair`. Rejections are returned with a reason and logged by the engine; nothing is inserted. This supersedes the "validation SELECT then `.insert()`" sketch under "Transactional matching insert" with a single atomic database transaction.
- *When matching runs.* After normalization in every extraction run (success and failure paths), after a manual indicator is added, after a correction, and on demand via the owner-only **Retry Matching** action (`getUser()` → report-owner check → service-role client → the same `runMatching`). Report-level outcome: `scam_reports.matching_status` (`pending` / `succeeded` / `failed`), `matching_error`, `matching_updated_at`, reset on insert. A matching failure only sets `matching_status = 'failed'`; the report and its indicators are never changed by it.
- *Review state.* The review state required above is `relationships.review_status = 'needs_review'` (default `'active'`). `reevaluate_relationship` (service-role only) runs whenever normalization applies a new result (`normalized` / `flagged`) and after every correction; under the same lock order it re-checks the rule against the indicators' current values (refusing with `changed` if they moved since the caller read them), moves an invalid `active` row to `needs_review` and a valid `needs_review` row back to `active`, and audits each transition (correcting Analyst or NULL for the system). `corroboration_level` is never changed by matching; when the relationship or either indicator carries non-default corroboration, the audit entry and result carry `corroboration_recheck_required = true`. **Task 8 must treat `needs_review` relationships as non-evidence.**
- *Stale pair matching again.* If re-matching proposes a pair that already has a row with identical recorded provenance (type, shared value, score, rule, algorithm), that row is reused: `needs_review` → `active`, audited (`relationship_reactivated`). If the pair now matches under different values or a different type, provenance is immutable and the pair is unique, so the row stays `needs_review` for Analyst review and the event is audited (`relationship_rematch_conflict`); no duplicate is ever created.
- *Limits (MVP).* Per run: up to 500 of the report's indicators and 500 candidates per lookup query (URL lead candidates are found with a `LIKE '%label%'` scan over URL indicators); truncation is reported in the run summary.

### Corroboration Level Transition Rules

| From | To | Trigger |
|---|---|---|
| `unverified` | `corroborated` | System: indicator matched by ≥ 2 **independent** sources via **exact_match** only (different analysts, distinct evidence files, non-duplicate content hashes); `similarity_lead` relationships do NOT contribute |
| `unverified` | `human-reviewed` | Analyst explicit confirmation action only — the system never sets this automatically |
| `corroborated` | `human-reviewed` | Analyst explicit confirmation action only |
| `*` | `disputed` | Analyst marks as disputed |
| `*` | `invalidated` | Analyst marks as invalidated |

Transitions are recorded in `analyst_audit_log` for all human-initiated changes, and in `indicator_corroboration_evidence` for automated corroboration events.

**Corroboration as implemented (Task 8, migration `20261202160000_corroboration.sql`, `lib/matching/independenceChecker.ts`, `corroboration.ts`, `reviewService.ts`).** Decisions approved for Task 8 are marked *(approved)*.

- *Counting.* `recalculate_indicator_corroboration(indicator)` (service-role only) is the only automated writer of `indicators.corroboration_level`. Under a row lock on the indicator it considers supporters reached through relationships that are `exact_match`, `review_status = 'active'`, not `disputed`/`invalidated`, and still valid (both normalized values equal the shared value), whose supporting indicator is not `disputed`/`invalidated`; those relationship rows are locked `FOR SHARE`, so an in-flight Analyst decision is waited for and re-checked. Each supporter is checked against stored provenance (report author, `evidence_file_id`, evidence `content_hash`): reasons in order `same_analyst`, `same_evidence_file`, `duplicate_evidence_content`. Because evidence files belong to one report, `same_evidence_file` implies the same report and author, so across reports `same_analyst` is reported first. One `indicator_corroboration_evidence` row per (indicator, supporter), unique index `ice_indicator_supporter_unique` (independence depends only on immutable provenance). Supporters are distinct indicators, so multiple relationships or repeated runs never inflate the count.
- *Threshold.* `corroborated` when at least one independent supporter exists — the indicator and that supporter are the two independent sources (Property 7; matches the testing-strategy case "two independent indicators for same value").
- *No evidence file (approved).* Indicators without an evidence file (manual entry, report text) never count and get no `indicator_corroboration_evidence` row; the UI explains "no evidence file".
- *System transitions.* `unverified → corroborated` and, *(approved)*, `corroborated → unverified` when qualifying support is gone (audited `indicator_corroboration_withdrawn`, `analyst_id` NULL, before/after). `human-reviewed`, `disputed` and `invalidated` are never changed by the system. Relationship corroboration levels are never set by the system *(approved)*.
- *Recalculation points.* After every matching run (the report's indicators, any currently corroborated one, and every matched counterpart), after relationship re-evaluation (the indicator and every counterpart) and after an Analyst decision (affected indicators and their exact-match neighbours). Recalculation failures mark `matching_status = 'failed'` so Retry Matching recalculates again.
- *Analyst review (approved: involved authors).* `review_corroboration(target, analyst, decision)` — indicator: author of its report; relationship: author of either report. Re-checked in the same transaction after `getUser()` and an RLS ownership check in the Server Action. Strict transition table *(approved)*: `human-reviewed` only from `unverified`/`corroborated` (and never for a `needs_review` relationship); any → `disputed`/`invalidated`; no reversal out of `disputed`/`invalidated` to `human-reviewed`. Audited as `confirm_indicator`, `dispute_relationship`, … with analyst id, `performed_at` and `reviewed_at` (Property 14).
- *Verification note (Task 8).* Database behaviour was verified with `npm run test:db` against local PostgreSQL 17.6 plus the Supabase stand-in shim (`supabase/verify/plain_postgres_supabase_shim.sql`) — not against hosted Supabase. During Task 8 verification, one standalone `--races-only` run reported two failed race checks; its output was not captured, so the failing checks and cause are unknown. It did not recur in nine subsequent runs (including directly after a fresh full run), and both Task 8 lock mutation tests were detected. The races rely on fixed sleeps and elapsed-time thresholds (≥ 700 ms), so a timing-related flake is possible; treat a recurrence as a real signal and capture its output.

### Row-Level Security Policies

All tables enable RLS. Writes to shared reference data (indicators, relationships, corroboration evidence) go through the service-role client inside authenticated Server Actions; reads are RLS-scoped per table:

```sql
-- scam_reports: Analysts read all; insert own; no deletes
ALTER TABLE scam_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read_all_reports" ON scam_reports FOR SELECT
  USING (auth.role() = 'authenticated');
CREATE POLICY "insert_own_reports" ON scam_reports FOR INSERT
  WITH CHECK (analyst_id = auth.uid());
-- DELETE: no policy → no delete via anon/user keys

-- indicators: read all; service-role inserts/updates
ALTER TABLE indicators ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read_all_indicators" ON indicators FOR SELECT
  USING (auth.role() = 'authenticated');

-- relationships: read all; service-role writes
ALTER TABLE relationships ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read_all_relationships" ON relationships FOR SELECT
  USING (auth.role() = 'authenticated');

-- evidence_files: analysts read metadata for reports they can see;
-- NO insert/update/delete via user keys. Evidence metadata (incl. the
-- server-computed content_hash used for independence checks) is created only
-- by the service-role client inside the authorized upload Server Action.
ALTER TABLE evidence_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read_evidence_metadata" ON evidence_files FOR SELECT
  USING (auth.role() = 'authenticated');

-- analyst_audit_log: APPEND-ONLY. Analysts read their own entries;
-- inserts only via the service-role workflow (no INSERT grant or policy for
-- user keys); UPDATE / DELETE / TRUNCATE rejected by trigger for every role.
ALTER TABLE analyst_audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read_own_audit" ON analyst_audit_log FOR SELECT
  USING (analyst_id = auth.uid());

-- investigation_reports: author reads own; all authenticated read;
-- service-role persists (after citation validation)
ALTER TABLE investigation_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read_investigation_reports" ON investigation_reports FOR SELECT
  USING (auth.role() = 'authenticated');
```

**Evidence storage access (Requirement 15.1/15.4).** Both buckets (`evidence-uploads` quarantine and `evidence`) are **private**. No permissive `storage.objects` policy grants `anon`/`authenticated` anything on them, and a RESTRICTIVE policy keeps both closed to user keys even if a broad permissive policy is added later. Analysts never read bucket objects directly; the Server Action issues **signed URLs** (60-second `createSignedUrl`) only for the `storage_path` of an `evidence_files` row the Analyst can read through RLS, after `getUser()`. Quarantine objects are never signed for download. Browsers write only via signed upload tokens (see "Evidence Upload Lifecycle").

**`evidence_upload_reservations` access.** RLS enabled; no grants to `anon`/`authenticated`; `service_role` has `SELECT` only; all state changes go through the `SECURITY DEFINER` functions listed in "Evidence Upload Lifecycle", whose `EXECUTE` privilege is revoked from `public`, `anon` and `authenticated` and granted to `service_role`.

**Service-role authorization guard.** Any Server Action / Route Handler that uses the admin client must, in order: (1) create SSR client, (2) `getUser()` → confirm authenticated Analyst, (3) authorize the specific operation (e.g., "matching engine may write relationships; it may only write rows referencing validated indicator/report pairs"), (4) then use the admin client. This guard lives in a shared helper (`lib/supabase/requireAnalyst.ts`) so no call site can skip it.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The reflection consolidated overlapping criteria: indicator provenance requirements (2.3, 2.7, 8.1, 14.2) collapse into one property; relationship provenance (3.4, 8.3) into another; matching criteria (3.1, 3.2, 3.5) into matching correctness; corroboration enum validity (4.4) folds into the independence property.

### Property 1: Normalization Idempotence

*For any* indicator type and raw value accepted by a normalizer, `normalize(normalize(x))` SHALL equal `normalize(x)`.

**Validates: Requirements 3.3**

### Property 2: Phone E.164 Round Trip

*For any* phone number string that the E.164 normalizer accepts as valid, parsing the normalized result back as E.164 SHALL yield the same canonical representation.

**Validates: Requirements 3.3**

### Property 3: Matching Correctness

*For any* set of stored indicators, the matching engine SHALL create an exact_match relationship for every pair of reports sharing an identical normalized indicator, and SHALL create no relationship between any pair of reports whose indicators share neither identical normalized values nor similarity above the threshold.

**Validates: Requirements 3.1, 3.2, 3.5**

### Property 4: Match Type Assignment

*For any* indicator pair evaluated by the matching engine, exactly one relationship type SHALL be assigned (never both), the assignment SHALL be symmetric under swapping A and B, and the similarity score SHALL be 1.0 for exact_match and in (0, 1) for similarity_lead.

**Validates: Requirements 3.6**

### Property 5: Indicator Provenance Completeness

*For any* indicator stored by the platform (AI-extracted or manually entered), the record SHALL contain non-null values for `report_id`, `evidence_file_id` (or explicit manual-entry reference), `extraction_method` (an AI model identifier or `manual_entry`), `extraction_timestamp`, and `review_status`.

**Validates: Requirements 2.3, 2.7, 2.8, 8.1, 14.2**

### Property 6: Relationship Provenance Completeness

*For any* relationship record created by the matching engine, the record SHALL contain non-null values for `relationship_type`, the shared indicators and their source reports, the normalization rule (exact) or similarity algorithm (lead), `discovery_timestamp`, and `review_status`.

**Validates: Requirements 3.4, 8.3, 14.2**

### Property 7: Corroboration Requires Independence

*For any* indicator whose corroboration_level is `corroborated`, at least two supporting indicators SHALL exist via **exact_match** relationships, from reports authored by different Analysts, drawn from distinct evidence files with **non-identical content hashes**; no indicator lacking such support, and no indicator supported only by similarity_lead evidence, SHALL ever hold `corroborated` status.

**Validates: Requirements 4.4, 4.5**

### Property 8: Independence Failure Reason Recorded

*For any* independence check that fails, the recorded reason SHALL be non-null and SHALL be one of `"same_analyst"`, `"same_evidence_file"`, or `"duplicate_evidence_content"`, and the indicator SHALL remain at `unverified`. Additionally, *for any* pair of evidence files with identical content hashes, an independence check over indicators derived from those files SHALL fail.

**Validates: Requirements 4.6**

### Property 9: Edit Preserves Original Extraction

*For any* indicator edited by an Analyst, the original AI-extracted value SHALL be retained in the record as provenance alongside the corrected value.

**Validates: Requirements 2.6**

### Property 10: Missing Description Rejected

*For any* report submission where the description is empty or whitespace-only, the submission SHALL be rejected with a validation error that identifies the description field, and no report SHALL be stored.

**Validates: Requirements 1.5**

### Property 11: Confidence Threshold Flagging

*For any* extracted indicator with confidence below 0.5, the indicator SHALL be marked `unverified` and flagged for review; for any indicator with confidence at or above 0.5, the flagged state SHALL NOT be set.

**Validates: Requirements 2.4**

### Property 12: Citation Blocking

*For any* AI-generated investigation summary, report generation SHALL be blocked if and only if the summary's citations do not cover every requested source report and at least one shared indicator.

**Validates: Requirements 7.3**

### Property 13: No Self-Relationships

*For any* relationship stored by the platform, `report_a_id` SHALL NOT equal `report_b_id`, and no duplicate relationship SHALL exist for the same unordered report pair and shared indicator.

**Validates: Requirements 3.2**

### Property 14: Human-Reviewed Audit Completeness

*For any* indicator or relationship whose corroboration_level is `human-reviewed`, an audit record SHALL exist identifying the confirming Analyst and the confirmation timestamp.

**Validates: Requirements 4.7**

---

## Error Handling

### AI Extraction Failures (Requirement 2.5)

- The `extractionService.ts` wraps the AI API call in a try/catch with a 30-second timeout.
- On failure (network error, rate limit, malformed response), the service returns `{ success: false, error: string }`.
- The Server Action persists the report and evidence records, sets an `extraction_status = 'failed'` field on the report, and returns the error message to the Analyst UI.
- The Analyst is shown a banner: "Extraction failed — you can add indicators manually or retry."
- A retry endpoint (`/api/extract/retry/[reportId]`) allows re-triggering extraction without re-uploading.

### Confidence Below Threshold (Requirement 2.4)

- Indicators with `confidence_score < 0.5` are stored with `review_status = 'flagged'` and `corroboration_level = 'unverified'`.
- The extraction review UI highlights flagged indicators with a yellow warning badge.
- Flagged indicators still participate in matching so that potential leads are not silently dropped, but the graph displays them with a dashed border.

### Citation Validation Failure (Requirement 7.3)

- If the AI summary contains no citation markers, `CitationValidationError` is thrown.
- The Investigation Report is NOT persisted.
- The Analyst UI displays: "Report generation blocked — the AI summary did not include citations to source indicators and reports. Please retry or narrow your selection."

### Supabase / Storage Failures

- File upload failures during evidence attachment surface as individual file errors; already-uploaded files are retained.
- Database constraint violations (e.g., attempting to delete a report with active relationships) return a 409 Conflict with a human-readable message.

### Matching Engine Errors

- Matching runs in-request after the report, evidence, and indicator writes complete (awaited async processing in the same Server Action response cycle). If matching fails, the report and its indicators are still saved and the report is shown as "matching pending."
- No background queue exists; recovery is user-driven: the report page offers a **Retry Matching** action that re-invokes `runMatching(reportId)` (idempotent — the unique-pair index makes re-runs safe).

---

## Testing Strategy

### Unit Tests (Vitest)

Target the pure logic layer with example-based and property-based tests. No network or database calls.

**Files to cover:**

| Module | Test focus |
|---|---|
| `lib/matching/normalization.ts` | Each normalizer (URL, phone, etc.) with concrete examples and edge cases |
| `lib/matching/matchingEngine.ts` | exact_match and similarity_lead detection with mocked normalizer output |
| `lib/matching/independenceChecker.ts` | Independence logic with mocked DB results |
| `lib/extraction/extractionService.ts` | Request building, response parsing, confidence thresholds (mocked AI API) |
| `lib/investigation/reportGenerator.ts` | Citation extraction regex; `CitationValidationError` on missing citations |

### Property-Based Tests (fast-check, min 100 iterations each)

Each property test runs `fc.check` with at least 100 generated examples and is tagged with:
`// Feature: gsin-fraud-intelligence-platform, Property N: <property text>`

| Property | Test description |
|---|---|
| Property 1 (Normalization Idempotence) | Generate arbitrary strings for each indicator type; assert `normalize(normalize(x)) === normalize(x)` |
| Property 2 (Phone E.164 Round Trip) | Generate valid phone number strings; assert `parseE164(normalizePhone(x)) ≡ normalizePhone(x)` |
| Property 3 (Matching Correctness) | Generate sets of indicators with known overlaps; assert exact_match relationships exist for identical pairs and no spurious relationships for unrelated pairs |
| Property 4 (Match Type Assignment) | Generate indicator pairs; assert exactly one type assigned, symmetry holds under A/B swap, score is 1.0 for exact and in (0,1) for lead |
| Property 5 (Indicator Provenance Completeness) | Generate IndicatorExtractionResult objects; assert all required provenance fields are non-null after storage mapping |
| Property 6 (Relationship Provenance Completeness) | Generate MatchResult objects; assert all required provenance fields are non-null in the resulting relationship record |
| Property 7 (Corroboration Requires Independence) | Generate corroboration evidence sets with varying analyst, evidence-file, and content-hash combinations; assert corroborated status is only reached when ≥ 2 independent (distinct analysts, distinct files, distinct hashes) exact_match sources exist |
| Property 8 (Independence Failure Reason Recorded) | Generate non-independent evidence pairs (shared analyst, shared file, or identical content hash); assert reason is always one of the three values and indicator stays `unverified` |
| Property 9 (Edit Preserves Original) | Generate indicator edit operations; assert original extraction value is always retained alongside the new value |
| Property 10 (Missing Description Rejected) | Generate form inputs with empty/whitespace descriptions; assert all are rejected and no report is stored |
| Property 11 (Confidence Threshold Flagging) | Generate confidence scores across the full [0,1] range; assert flagged iff score < 0.5 |
| Property 12 (Citation Blocking) | Generate AI summary texts with and without citation markers; assert blocked iff citations are incomplete |
| Property 13 (No Self-Relationships) | Generate matching runs with any indicator set; assert `report_a_id !== report_b_id` and no duplicate relationship for same unordered pair + indicator |
| Property 14 (Human-Reviewed Audit Completeness) | Generate confirmation sequences; assert every human-reviewed record has a corresponding audit log entry with analyst ID and timestamp |

### Integration Tests (Vitest + Supabase local dev)

Run against a local Supabase instance (`supabase start`). Cover:

- Full report submission with mock AI extraction response → verify indicators stored with correct provenance.
- Matching pipeline: insert two reports with shared indicators → verify relationship record created.
- RLS enforcement: verify anon requests are rejected; verify authenticated reads succeed.
- Evidence file upload → storage path recorded; file retrievable.
- Corroboration level transition: insert two independent indicators for same value → verify level upgrades to `corroborated`.

**As implemented (Task 15.1).** `integration/supabase.integration.test.ts`, run with `npm run test:integration` (separate Vitest config; excluded from `npm test`). It drives the real services (`authorizeEvidenceUploads` / signed upload / `finalizeEvidenceUpload`, `runReportExtraction` with a mocked AI provider, matching, corroboration, `createEvidenceSignedUrl`) through real supabase-js clients — service role, anon, and two freshly created Analysts signed in with passwords — against a Supabase instance named only by `GSIN_IT_SUPABASE_URL` / `GSIN_IT_SUPABASE_ANON_KEY` / `GSIN_IT_SUPABASE_SERVICE_ROLE_KEY` (never the app's own variables). Without them every test reports **skipped** with the reason; `GSIN_IT_REQUIRED=1` turns that into a failure. Audited rows are append-only, so the suite targets local or disposable instances only (`integration/README.md`).

**Executed (2026-12-03).** Against the hosted Supabase test project "GSIN-Verification" (dedicated, confirmed disposable) with `GSIN_IT_REQUIRED=1`: 9 passed, 0 failed, 0 skipped. Real Auth, PostgreSQL/PostgREST and Storage; the AI provider mocked. Data left in place as approved: 2 Auth users `it-<run>-a/b@gsin-it.example`, 2 reports "IT report a/b <run>", 2 evidence files and Storage objects, 2 upload reservations, 2 indicators, 1 exact_match relationship, 2 corroboration-evidence rows and 2 audit entries; no existing row changed.

### End-to-End MVP Core Test (Playwright)

**As implemented (Task 15.2, `e2e/`, `e2e/README.md`).** Project `public` (no Supabase): protected pages redirect to sign-in with the return path, the sign-in page renders, unauthenticated download / retry / cron requests are refused. Project `seeded` (needs a seeded project and `E2E_ANALYST_EMAIL` / `E2E_ANALYST_PASSWORD`; skips with the reason otherwise): the seven steps below, dashboard selection, wrong-password rejection, report submission with a real file upload and manual indicator, read-only access for a second Analyst (`E2E_ANALYST2_*`), and — only with `E2E_AI=1` (real AI call) — generating, viewing and downloading a cited investigation report. Edges are selected through the graph's keyboard-accessible "Relationships list" (canvas edges are not reachable by keyboard or by DOM locators). Traces and videos are off because they would record typed passwords.

**Executed (2026-12-03, hosted test project, Chromium, `npm run dev`).** `mvp-core.spec.ts`: 4 passed, 1 skipped (the real-AI investigation report test; `E2E_AI` unset) — see "MVP Core Checkpoint (Task 12)". `report-flow.spec.ts`: 1 passed, with the app started with `EXTRACTION_PROVIDER=disabled` (Next keeps process variables over `.env.local`), so extraction fails with a configuration error before any network call and no AI call is made. The first run failed on a test defect — the evidence file name also appears as an option of the manual-indicator "Source" select, so `getByText(<file name>)` matched twice; the assertion is now scoped to the file's evidence-list item — and was re-run once. Data left in place: 2 reports "E2E report <run>" (the first without an indicator), 2 evidence files and Storage objects, 1 manual URL indicator, upload reservations and audit entries; neither run created relationships.

Verify the unbreakable chain against the seeded synthetic data:

1. Sign in as a seeded Analyst.
2. Load the seed data (or assert it is already loaded).
3. Navigate to the Investigation Graph.
4. Assert graph contains ≥ 3 report nodes and ≥ 1 exact_match edge and ≥ 1 similarity_lead edge.
5. Click an exact_match edge → assert detail panel shows shared indicator, source reports, and evidence links.
6. Click a similarity_lead edge → assert label reads "Potential Lead", not "Confirmed".
7. Click an evidence link → assert evidence viewer opens.

### MVP Core Checkpoint (Task 12) — what is verified where

- **Automated, in-process (`lib/checkpoint/mvpCore.test.ts`).** The seven steps above on the seeded data in one session, without a browser: `runSeed` (real orchestration, normalizer, matching engine, match rules) against the in-memory Supabase stand-in → signed in as a seed Analyst → `loadGraphData` → headless Cytoscape (3 report nodes, 6 solid exact_match edges, 1 dashed similarity_lead edge) → select the A↔C phone edge and keep the selection across a re-layout → detail panel (shared value, both source reports, two evidence files, corroborated) → the lead's panel reads "Potential Lead — not a confirmed match." → the real `getEvidenceSignedUrl` Server Action issues a 60-second signed URL for exactly that seed object; signed-out and unknown-file requests are refused.
- **Automated, PostgreSQL 17.6 + Supabase stand-in (`npm run test:db`).** The same rules on the real schema: the backend chain (`task9_backend_chain.sql`), the graph's RLS reads (`task10_graph_reads.sql`) and the seed replayed twice (`task11_seed.sql`).
- **Production server without Supabase configuration.** `next start`: protected pages and the retry API redirect to sign-in, the sign-in page explains the missing configuration, and the cron endpoint fails closed (`not_configured`).
- **Verified on a real Supabase project and in a real browser (2026-12-03).** Hosted project "GSIN-Verification" (dedicated test project, confirmed disposable), `npm run dev`, Chromium driven by Playwright:
  - *Schema.* All 22 public functions defined by the nine migrations and all application tables are exposed by the project's PostgREST API; both buckets are private. (Checked through the API; the CLI migration history was not read.)
  - *Seed.* The project had already been seeded. `npm run seed` ran twice: both exited 0, created nothing ("created 0" for Analysts, reports, evidence and indicators) and reported "7 of 7 expected found"; corroboration as designed (A/C phone and A/B/C company `corroborated`). A before/after snapshot of every table showed that the only changes were `matching_updated_at` / `updated_at` on the three seed reports (the documented matching bookkeeping) — no rows added, removed or otherwise changed, including the project's one non-seed report.
  - *Browser.* Sign-in as `analyst.one@gsin-seed.example` through Supabase Auth → `/graph`. Among the three seed reports: 6 exact-match and 1 potential-lead relationship (the project also holds one non-seed test report that adds two exact matches on `+12025550147`, so the page shows 4 reports and 9 relationships); screenshot: exact edges solid, the lead dashed and labelled "Potential lead 0.90". The A↔C phone edge's panel shows the shared value, both source reports and two "View evidence" buttons; "View evidence" returns a Storage `object/sign/evidence/...` URL whose token lifetime (`exp − iat`) is 60 s, the file is served through it (HTTP 200, seed marker present) and not through a public URL (HTTP 400); the lead's panel reads "Potential Lead — not a confirmed match."; no browser console errors.
  - *Playwright.* `npx playwright test --project=seeded e2e/mvp-core.spec.ts`: 4 passed, 1 skipped (the real-AI test, `E2E_AI` unset). The first run failed on a test defect: the exact-edge locator matched every `+12025550147` edge, and the project's non-seed report shares that number; the locator is now anchored to the seeded A↔C pair.
  - *Not covered by this run.* A production build (`next start`) against Supabase, browsers other than Chromium, a human-driven session, real AI calls, upload of new evidence, the integration suite and `report-flow` (Task 15), and Vercel.
- **Original procedure** (the literal Task 12 run; automated in Task 15.2): (1) set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SEED_ANALYST_PASSWORD` in `.env.local` and apply the migrations; (2) `npm run seed` twice — the second run must report everything as existing and "7 of 7 expected found"; (3) `npm run dev`, sign in as `analyst.one@gsin-seed.example`; (4) open `/graph`, click an exact-match edge and the dashed lead edge; (5) "View evidence" in the panel must open the text file via a signed URL. This exercises what the stand-ins cannot: Supabase Auth sign-in, Storage upload / signed URLs, PostgREST request shapes (supabase-js upsert / filters), and real browser rendering and interaction timing.

### Secondary Feature Tests

Investigation Report generation and dashboard analytics are tested independently and must not import or depend on graph rendering code, ensuring their test failures cannot cascade to MVP core tests.

---

## Seed Script Design

### File: `scripts/seed.ts` (Node.js)

Run with `npm run seed` = `node --env-file-if-exists=.env.local --conditions=react-server --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./scripts/register-ts-paths.mjs scripts/seed.ts` (instead of the `npx tsx` named in tasks.md). Node ≥ 22.18 executes the TypeScript directly (built-in type stripping), so **no `tsx` dependency** is added; `scripts/ts-paths-hooks.mjs` only resolves the `@/` alias and extensionless imports. The `react-server` condition makes `server-only` a no-op, so the seed uses the same service-role client as the server (`lib/supabase/admin.ts`) and the production normalizer, matching engine and corroboration. Requires `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `SEED_ANALYST_PASSWORD` (≥ 12 characters; used only when the seed Analysts are created, never printed). The plan is `lib/seed/seedPlan.ts`, the runner `lib/seed/runSeed.ts`.

**Idempotency (deterministic `seed_key`).** Every report, evidence file and indicator has a seed key (`seed:report:A`, `seed:evidence:B:2`, `seed:indicator:C:phone`, …). Each entity is looked up by seed key and **inserted only if missing** (supabase-js `upsert(..., { onConflict: 'seed_key', ignoreDuplicates: true })` = `ON CONFLICT (seed_key) DO NOTHING`), so a re-run creates nothing and a run after a partial failure adds only what is missing. Existing seed rows are **never updated** (provenance stays as first written); a difference from the plan is reported as drift and fails the run instead of being "repaired". Seed Analysts are found by email (Auth assigns their ids) and created only if absent. Evidence objects use a deterministic path `<reportId>/<uuid derived from the seed key>.txt` and are uploaded with `upsert: false`; an object already stored by a failed earlier run is kept, never overwritten. The only writes a re-run performs are the matching run's bookkeeping (`matching_status`, `matching_updated_at`).

### Three Synthetic Investment Scam Reports

**Report A — "NovaTrade Capital"**

- Narrative: Victim received cold-call from "NovaTrade Capital" promising 40% annual returns on crypto trading. Transferred funds to wallet. Contact then ceased.
- Indicators:
  - URL: `https://novatrade-capital.com/invest` (exact match shared with Report B)
  - Phone: `+1 202 555 0147` → E.164: `+12025550147` (exact match shared with Report C; NANP 555-0100–0199 fictional range)
  - Social: `@NovaTradeCapital` on Telegram (exact match shared with Report B)
  - Company: `NovaTrade Capital LLC` (exact match shared with Report B and C)
  - Crypto wallet: `bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh` (unique to A)
- Evidence: `evidence-a1.txt` (fabricated chat log)

**Report B — "NovaTrade Investments"**

- Narrative: Victim discovered investment platform via Instagram ad. Deposited funds; withdrawal requests were blocked citing "tax clearance fees."
- Indicators:
  - URL: `https://novatrade-capital.com/invest` (exact match with A)
  - URL: `https://novatrade-investments.net/portal` (similarity lead with Report C — same host label and path, different TLD: `.net` vs `.org`; `url_tld_subdomain_v1` score 0.9)
  - Social: `@NovaTradeCapital` on Telegram (exact match with A)
  - Company: `NovaTrade Capital LLC` (exact match with A and C)
  - Phone: `+44 20 7946 0123` → E.164: `+442079460123` (unique to B; Ofcom London drama range 020 7946 0000–0999)
- Evidence: `evidence-b1.txt` (fabricated email thread), `evidence-b2.txt` (fabricated withdrawal rejection notice)

**Report C — "Global Nova Investments"**

- Narrative: Victim was introduced through a WhatsApp group to a "Global Nova Investments" scheme guaranteeing returns. Losses resulted after funds were transferred.
- Indicators:
  - URL: `https://novatrade-investments.org/portal` (similarity lead with Report B — `.org` vs `.net`)
  - Phone: `+1 202 555 0147` → E.164: `+12025550147` (exact match with A)
  - Company: `NovaTrade Capital LLC` (exact match with A and B)
  - Social: `@GlobalNovaInvest` on WhatsApp (unique to C)
  - Crypto wallet: `0x71C7656EC7ab88b098defB751B7401B5f6d8976F` (unique to C)
- Evidence: `evidence-c1.txt` (fabricated WhatsApp transcript)

**Phone numbers (Task 11 decision).** Both numbers are in ranges officially reserved for fictional use **and** pass the production validation (`libphonenumber-js/max`, `parsePhoneNumberWithError` + `isValid()`, no default country) — asserted in `lib/seed/seedPlan.test.ts`:

| Number | E.164 | Reservation |
|---|---|---|
| `+1 202 555 0147` | `+12025550147` | NANPA keeps 555-0100 through 555-0199 reserved for entertainment/advertising (fictitious, non-working) use — https://nanpa.com/numbering/555-line-numbers. Area code 202 is a real NANP area code so the number is structurally valid. |
| `+44 20 7946 0123` | `+442079460123` | Ofcom sets aside 020 7946 0000 to 020 7946 0999 (London) for TV and radio drama — https://www.ofcom.org.uk/phones-and-broadband/phone-numbers/numbers-for-drama |

Format validity confirms only a syntactically valid number, not that it is assigned or reachable. Other identities are fictional too: emails use the reserved `.example` TLD (`analyst.one@gsin-seed.example`, `analyst.two@gsin-seed.example`), and every evidence file and report narrative is marked as fictional seed data.

### Expected Relationships After Seeding

| Relationship | Type | Shared Indicator |
|---|---|---|
| A ↔ B | `exact_match` | URL `novatrade-capital.com/invest` |
| A ↔ B | `exact_match` | Telegram `@NovaTradeCapital` |
| A ↔ B | `exact_match` | Company `NovaTrade Capital LLC` |
| A ↔ C | `exact_match` | Phone `+12025550147` |
| A ↔ C | `exact_match` | Company `NovaTrade Capital LLC` |
| B ↔ C | `exact_match` | Company `NovaTrade Capital LLC` |
| B ↔ C | `similarity_lead` | URL `novatrade-investments.net/portal` ≈ `novatrade-investments.org/portal` |

### Seed Script Steps

1. Create the service-role client (`createSupabaseAdminClient`).
2. Ensure the two seed Analysts (`auth.admin.listUsers` by email; `auth.admin.createUser` with `email_confirm` only when missing).
3. Insert missing Reports A, B, C (Analyst 1 authors A and B; Analyst 2 authors C — enabling independence checks).
4. For each missing evidence file: upload to the private `evidence` bucket at its deterministic `<reportId>/<uuid>.txt` path (never the original filename), then insert its `evidence_files` row (server-computed SHA-256, `extraction_path = 'direct_text'`, `extracted_text` = content) — promptly, since cleanup treats unreferenced `evidence` objects older than 1 hour as orphans.
5. Insert missing indicators with full provenance: `extraction_method = 'seed_script'`, `original_extraction_value` = raw value, evidence file, extraction timestamp, and `normalized_value` / `normalization_rule` from the production normalizer (normalization deliberately skips `seed_script` rows, so the seed supplies them). Mark the seed reports' `extraction_status = 'succeeded'` once (only while still `pending`), so the UI does not offer an AI run for them.
6. Run the production matching engine (`runMatchingAndRecordStatus`) for A, B and C. Relationships are therefore **discovered**, not inserted by hand: they carry the engine's provenance and no `seed_key` (the unique pair index keeps them idempotent); corroboration is recalculated by the engine.
7. Verify (Task 11.2): exactly the seven relationships below exist among the seed reports — no missing, no unexpected — and report counts, corroborated indicators and any drift. The script exits non-zero on any mismatch.

Expected corroboration after seeding: the A↔C phone and company indicators and the B↔C company indicator are independent (different Analysts, files and content hashes), so A/C phone and A/B/C company become `corroborated`; A↔B pairs share an Analyst (`same_analyst`), and the similarity lead never counts.

**Verification.** `lib/seed/runSeed.test.ts` runs the real seed orchestration, normalizer, matching engine and match rules against an in-memory Supabase stand-in (fresh run, re-run with no changes, recovery after failed runs, drift). `supabase/verify/task11_seed.sql` — generated from the plan by `scripts/generate-seed-verify-sql.ts` and checked for staleness by a unit test — replays the seed's writes as `service_role` on PostgreSQL twice, records the proposed relationships through `record_relationship`, runs corroboration, and proves nothing changes on the second pass. Neither exercises hosted Supabase Auth, Storage or PostgREST; run `npm run seed` against a real project to verify those.

---

## Security

### Final Guardrail Verification (Task 16)

- *Catalog-wide database checks* (`supabase/verify/task16_guardrails.sql`, part of `npm run test:db`): no `public` function is executable by `anon` or `authenticated`; every `SECURITY DEFINER` function pins `search_path = ''`; `gsin_private` is not usable by `anon` / `authenticated` and holds trigger functions only; RLS is enabled on every public table; `anon` holds no table privilege; Analysts cannot update / delete / truncate any table and may insert only `scam_reports`; the audit log is append-only for every role (privileges + triggers); the lead-never-corroborated, disclaimer, flagged-or-pending and independence-reason constraints, the unique relationship pair and the provenance guards exist; both evidence buckets are private and no permissive storage policy targets `anon` / `authenticated`. These enumerate the catalog, so a future object that misses a `REVOKE` or RLS is caught without a dedicated test.
- *Static source checks* (`lib/checkpoint/guardrails.test.ts`, part of `npm test`): no raw-HTML rendering anywhere; outbound HTTP only in the two AI providers (configured endpoint) and same-origin routes — no messaging, publishing or tracking dependencies (Requirement 10.4); no accusatory or proof-claiming UI copy, and every "Potential lead" label states it is unconfirmed (10.1); the investigation disclaimer is fixed system text (10.2); no client component imports server-only modules, and every module reading service-role / AI / cron secrets is `server-only`.
- *Residual trust assumption.* The service role (server only, used after `getUser()` and authorization) still holds `DELETE` on provenance tables; no application code deletes indicators, relationships, evidence or reports (the only SQL delete prunes expired rate-limit rows), and orphan cleanup removes only Storage objects no evidence row references. A delete-blocking trigger was not added because it would change completed behaviour and the verification harness's fixture cleanup.
- *Reviewed similarity leads (approved, 2026-12-04).* Requirement 4.7 and the Task 8 transition table let an involved Analyst set a similarity lead to `human-reviewed`; Requirements 4.2 / 10.1 forbid presenting a lead as confirmed. Resolution — presentation only, transitions unchanged: `relationshipLevelLabel` (`lib/matching/corroborationView.ts`) renders a lead's `human-reviewed` level as "Reviewed by an Analyst — still a potential lead, not a confirmed match" on the report page, graph detail panel and dashboard; the review button on a lead reads "Mark reviewed (stays a potential lead, not a confirmed match)"; a lead edge never receives the `human-reviewed` (or corroborated) class; investigation contexts and reports call it "POTENTIAL LEAD … reviewed by an Analyst, still unconfirmed".
- *Configuration errors (2026-12-04).* An unsupported `EXTRACTION_PROVIDER` / `SUMMARY_PROVIDER` value is reported without echoing it ("… is set to an unsupported value"), because the message is stored on the report and shown to Analysts and a misplaced secret must not leak through it. Server logs record error messages and ids only — never evidence text, AI responses or keys.
- *Final pass (2026-12-04).* Added static checks: no other outbound channel (XHR, `sendBeacon`, WebSocket, EventSource, Node `http`/`https`/`net`/`tls`/`dgram`, realtime channels); lead labelling and edge classes; every relationship-level display goes through `relationshipLevelLabel`; configuration errors never echo values (property test). Results: `npm test` 670 passed; `npm run test:db` 461 SQL + 59 race checks passed (local PostgreSQL 17 + stand-in, not hosted). Hosted test project, read-only only: the anon role gets HTTP 401 from PostgREST (its OpenAPI document lists no table or function) and lists no object in either bucket; no hosted data changed. The dev server's compiled browser output contains none of the four secret values (service-role key, AI key, cron secret, seed password); its development source maps embed the source of `"use server"` modules (e.g. `app/evidence/actions.ts`, an import of `withAuthorizedAdmin`), which is a development-only artifact — production browser source maps are off and the last production bundle scan (Task 16, first pass) found no hits. Not re-run in this pass: the production build and its bundle scan (the dev server was using `.next`), the hosted integration / E2E suites (they write data; passed in Tasks 12 and 15).
- *Known open risks (not changed in Task 16).* Sign-up is open (Requirement 11.1), so anyone who registers becomes an Analyst who can read all intelligence and evidence — acceptable for the synthetic demo, not for real data. Investigation report generation has no per-Analyst rate limit beyond the two-minute duplicate guard. No security headers (CSP, `frame-ancestors`) are configured. The fixed disclaimer is enforced by the application and a non-blank CHECK, not by the database comparing it to the fixed text.

### Environment Variables

All secrets are stored in `.env.local` (local) and Vercel environment variables (production). No secrets are embedded in source code or committed to the repository.

Required variables:

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=        # server-only, never NEXT_PUBLIC_
EXTRACTION_PROVIDER=openai        # openai | anthropic
EXTRACTION_MODEL=                 # e.g. gpt-4o-2024-11-20 (no hard-coded default in code)
SUMMARY_PROVIDER=openai
SUMMARY_MODEL=
AI_API_KEY=                       # server-only
AI_API_BASE_URL=
NEXT_PUBLIC_APP_URL=
CRON_SECRET=                      # server-only; authenticates the Vercel Cron cleanup endpoint
```

**Vercel deployment.** `vercel.json` schedules `GET /api/cron/evidence-cleanup` (`0 2 * * *`, the Hobby-plan maximum of once a day; use `*/15 * * * *` on Pro). Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when `CRON_SECRET` is set in the project. The middleware exempts `/api/cron/*` from the session redirect; the route authenticates itself. Upload finalization runs in Server Actions with `maxDuration = 60`.

> `EXTRACTION_MODEL` and `SUMMARY_MODEL` have no hard-coded fallback in source code. They are validated lazily when the provider is created or invoked — never at application startup: if unset, the feature that needs them returns a descriptive configuration error rather than silently using another model, and the rest of the application (including manual indicator entry) keeps working. `EXTRACTION_PROVIDER` currently supports `openai`.

### HTTPS

Vercel enforces HTTPS on all deployments. Local development uses `next dev` over HTTP; Supabase's TLS handles DB and storage connections in all environments.

### Evidence File Upload Constraints (Requirement 15.4)

Enforced before a file is accepted as evidence: by the quarantine bucket itself at upload time (size limit and allowed content types), by the authorization Server Action on the browser's claims, and authoritatively by finalization on the actual uploaded bytes:

| Constraint | Rule |
|---|---|
| Allowed MIME types | `image/png`, `image/jpeg`, `image/gif`, `application/pdf`, `text/plain`, `text/csv` |
| Maximum file size | 10 MB per file |
| Maximum files per report | 10 files |

If a file fails validation, it is rejected with a descriptive error and its quarantined bytes are deleted; files accepted earlier in the same batch are retained.

### SQL Injection

All database interactions use the Supabase client's parameterized query builder. Raw SQL strings are only used in migration files, never in application code.

### Input Sanitization

Report title and description fields are sanitized server-side (strip null bytes, enforce max length 10,000 characters). Indicator raw values are stored as-is; they are always rendered as text, never evaluated.

## Design Limitations

1. **Hash-based evidence deduplication catches identical copies only.** A file re-encoded, re-screenshotted, cropped, or converted (e.g., PNG → JPEG, PDF re-export) produces a different SHA-256 hash and is not recognized as a duplicate source. Perceptual/near-duplicate hashing is deliberately out of MVP scope; the three-condition independence check (analyst, file, hash) is a best-effort guard, not proof of independence.
2. **VLM extraction quality varies.** Image evidence is transcribed by a vision-language model; transcription of screenshots with small text, non-Latin scripts, or stylized UI may be incomplete or hallucinated. Low-confidence indicators are flagged and never treated as corroborated, but Analyst review is the real quality gate.
3. **PDF extraction limited to the text layer.** `unpdf` reads embedded text only; scanned/image-only PDFs yield no text (recorded as `extraction_failed`). No OCR fallback exists in the MVP.
4. **MVP transactional scope.** Supabase JS does not expose arbitrary multi-statement transactions; "transactional validation" for relationship creation means validate-then-insert sequences per pair plus DB constraints (unique index, CHECKs). A concurrent double-insert between validation and insert is still caught by the unique index, but the application-level cross-row checks (indicator belongs to report) run before the insert, not atomically with it. A Postgres function via RPC can close this gap if needed post-MVP.
5. **In-request processing time.** Evidence is finalized (download ≤ 10 MB, validate, hash, text extraction) in one Server Action call per file with `maxDuration = 60`, rather than in one request for the whole batch; indicator extraction and matching still run in-request. Vercel function timeouts bound per-file processing; images with slow AI transcription may need Analyst retry.
6. **Phone validation is syntactic.** `libphonenumber-js` `isValid()` confirms format plausibility only — not that a number is real, assigned, or reachable.
7. **Auth session refresh depends on middleware.** Route protection is enforced by `middleware.ts` plus per-action `getUser()` checks; a route accidentally omitted from the middleware matcher is still protected by the Server Action guard, but Server Components rendering protected data should call `getUser()` themselves.
8. **Signed upload tokens cannot be revoked or shortened.** Supabase issues them with a fixed lifetime (≈ 2 hours). The 15-minute reservation bounds finalization, but a report owner can upload again with an old token after the quarantine object was deleted; such objects are never evidence and are removed by the next cleanup run (daily on the Vercel Hobby plan).
9. **Cleanup relies on Vercel Cron and reads `storage.objects` via SQL** (read-only) to join against reservations and metadata; deletions always go through the Storage API.

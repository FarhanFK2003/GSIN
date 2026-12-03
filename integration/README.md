# Supabase integration tests (Task 15.1)

`integration/supabase.integration.test.ts` runs the real application services (report
submission under RLS, direct-to-Storage evidence upload and server verification, AI
extraction with a **mocked** provider, normalization, matching, corroboration, signed
evidence URLs) against a **real Supabase instance** — database, Auth, Storage and PostgREST.
It is separate from `npm test` (which uses fakes and stand-ins) and never makes AI calls.

## Requirements

A Supabase instance with every migration in `supabase/migrations/` applied:

- local: `supabase start`, then apply the migrations (e.g. `supabase db reset`), or
- a disposable hosted project used only for testing.

The tests create two uniquely named Analysts (`it-<run>-a@gsin-it.example`) and their
reports, evidence and indicators. Audit history is append-only by design, so audited rows
are not deleted afterwards — **never point these tests at a production project.**

## Run

```sh
GSIN_IT_SUPABASE_URL=...                \
GSIN_IT_SUPABASE_ANON_KEY=...           \
GSIN_IT_SUPABASE_SERVICE_ROLE_KEY=...   \
npm run test:integration
```

The variables are deliberately distinct from the application's own
(`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`), so a developer's `.env.local` can
never be used by accident. Keep them out of shell history and CI logs (use secret storage).

Without them every test is reported **skipped** with the reason — never as passed.
Set `GSIN_IT_REQUIRED=1` (e.g. in CI) to fail instead of skipping.

## What is covered

| Test | Requirement |
|---|---|
| anonymous requests to reports, indicators, relationships, evidence and investigation reports are rejected | 15.1 (RLS) |
| an Analyst inserts their own report under RLS; inserting one for another Analyst fails | 11, 2.3 |
| evidence upload: reservation → signed upload → server verification (SHA-256) → `evidence_files` row → file retrieved through a signed URL; another Analyst cannot authorize uploads to the report | 1, 15.1 |
| full submission with a mocked AI response → indicator with provenance (model id, original value, evidence file, confidence) and normalized value | 2.3 |
| a second Analyst's report with the same indicator → `exact_match` relationship | 3.2 |
| independent evidence (different Analysts, files, hashes) → both indicators `corroborated` | 4.5 |
| authenticated Analysts read shared intelligence but cannot write indicators or call privileged functions (`recalculate_indicator_corroboration`, another Analyst's `edit_indicator`) | 15.1 |

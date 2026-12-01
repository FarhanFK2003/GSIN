-- GSIN Task 2 — database verification script.
--
-- Run against a database that already has the supabase/migrations applied, as a
-- superuser / the `postgres` role (it switches to anon / authenticated / service_role
-- itself). Everything runs in one transaction that is ROLLED BACK, so no data persists.
-- The first failing expectation aborts with "FAIL <label>: ...".
--
--   psql -X -v ON_ERROR_STOP=1 -d <db-url> -f supabase/verify/schema_integrity_and_rls.sql
--
-- Works on Supabase local (`supabase start`) and on plain PostgreSQL prepared with
-- supabase/verify/plain_postgres_supabase_shim.sql (see scripts/verify-db.mjs).

begin;

-- ---------------------------------------------------------------------------
-- Assertion helpers (dropped by the final ROLLBACK)
-- ---------------------------------------------------------------------------
create schema gsin_test;
grant usage on schema gsin_test to anon, authenticated, service_role;

create function gsin_test.expect_error(
  label text, stmt text, expected_state text, expected_message text default null
) returns void language plpgsql as $$
declare
  st  text;
  msg text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st <> expected_state then
      raise exception 'FAIL %: expected SQLSTATE %, got % (%)', label, expected_state, st, msg;
    end if;
    if expected_message is not null and position(expected_message in msg) = 0 then
      raise exception 'FAIL %: expected message containing "%", got "%"', label, expected_message, msg;
    end if;
    raise notice 'PASS %', label;
    return;
  end;
  raise exception 'FAIL %: statement succeeded, expected SQLSTATE %', label, expected_state;
end;
$$;

create function gsin_test.expect_ok(label text, stmt text) returns void language plpgsql as $$
declare
  st  text;
  msg text;
begin
  execute stmt;
  raise notice 'PASS %', label;
exception when others then
  get stacked diagnostics st = returned_sqlstate, msg = message_text;
  raise exception 'FAIL %: unexpected error % (%)', label, st, msg;
end;
$$;

create function gsin_test.expect_value(label text, query text, expected text) returns void
language plpgsql as $$
declare
  actual text;
begin
  execute query into actual;
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, coalesce(expected, 'NULL'), coalesce(actual, 'NULL');
  end if;
  raise notice 'PASS %', label;
end;
$$;

grant execute on all functions in schema gsin_test to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Fixtures. Report ids are chosen so A < B < C (canonical relationship ordering).
--   Analyst 1 (u1) authors A and B; Analyst 2 (u2) authors C.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'analyst1@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'analyst2@example.test');

set local role service_role;

select gsin_test.expect_ok('service_role inserts reports (seed_key and NULL seed_keys)', $q$
  insert into public.scam_reports (id, analyst_id, title, description, seed_key) values
    ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'Report A', 'Narrative A', 'seed:report:A'),
    ('b0000000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111', 'Report B', 'Narrative B', null),
    ('c0000000-0000-0000-0000-00000000000c', '22222222-2222-2222-2222-222222222222', 'Report C', 'Narrative C', null)
$q$);

select gsin_test.expect_ok('service_role inserts evidence files', $q$
  insert into public.evidence_files (id, report_id, file_name, storage_path, mime_type, size_bytes, content_hash) values
    ('ea000000-0000-0000-0000-0000000000ea', 'a0000000-0000-0000-0000-00000000000a', 'evidence-a1.txt', 'evidence/a/1.txt', 'text/plain', 120, repeat('a', 64)),
    ('eb000000-0000-0000-0000-0000000000eb', 'b0000000-0000-0000-0000-00000000000b', 'evidence-b1.txt', 'evidence/b/1.txt', 'text/plain', 140, repeat('b', 64)),
    ('ec000000-0000-0000-0000-0000000000ec', 'c0000000-0000-0000-0000-00000000000c', 'evidence-c1.txt', 'evidence/c/1.txt', 'text/plain', 160, repeat('c', 64))
$q$);

select gsin_test.expect_ok('service_role inserts AI, seed and manual indicators', $q$
  insert into public.indicators
    (id, report_id, evidence_file_id, indicator_type, raw_value, normalized_value, normalization_rule,
     extraction_method, extraction_model_id, extracted_by_analyst_id, confidence_score, original_extraction_value)
  values
    ('1a000000-0000-0000-0000-0000000001a0', 'a0000000-0000-0000-0000-00000000000a', 'ea000000-0000-0000-0000-0000000000ea',
     'url', 'https://novatrade-capital.com/invest', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1',
     'model-x', 'model-x', null, 0.9, 'https://novatrade-capital.com/invest'),
    ('1b000000-0000-0000-0000-0000000001b0', 'b0000000-0000-0000-0000-00000000000b', 'eb000000-0000-0000-0000-0000000000eb',
     'url', 'https://novatrade-capital.com/invest', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1',
     'seed_script', null, null, 1.0, 'https://novatrade-capital.com/invest'),
    ('1b000000-0000-0000-0000-0000000002b0', 'b0000000-0000-0000-0000-00000000000b', 'eb000000-0000-0000-0000-0000000000eb',
     'url', 'https://novatrade-investments.net/portal', 'https://novatrade-investments.net/portal', 'url_canonicalization_v1',
     'seed_script', null, null, 1.0, 'https://novatrade-investments.net/portal'),
    ('1c000000-0000-0000-0000-0000000001c0', 'c0000000-0000-0000-0000-00000000000c', 'ec000000-0000-0000-0000-0000000000ec',
     'url', 'https://novatrade-investments.org/portal', 'https://novatrade-investments.org/portal', 'url_canonicalization_v1',
     'seed_script', null, null, 1.0, 'https://novatrade-investments.org/portal'),
    ('1a000000-0000-0000-0000-0000000002a0', 'a0000000-0000-0000-0000-00000000000a', null,
     'company_identity', 'NovaTrade Capital LLC', 'novatrade capital llc', 'passthrough_v1',
     'manual_entry', null, '11111111-1111-1111-1111-111111111111', null, 'NovaTrade Capital LLC')
$q$);

-- Two unparseable phone numbers with identical raw values in different reports: stored
-- with normalized_value NULL and flagged; they must never be matched to each other.
select gsin_test.expect_ok('service_role stores unparseable indicators (normalized_value NULL, flagged)', $q$
  insert into public.indicators
    (id, report_id, evidence_file_id, indicator_type, raw_value, normalized_value, normalization_rule,
     extraction_method, extraction_model_id, review_status, confidence_score, original_extraction_value)
  values
    ('1a000000-0000-0000-0000-0000000003a0', 'a0000000-0000-0000-0000-00000000000a', 'ea000000-0000-0000-0000-0000000000ea',
     'phone_number', 'call 555-01', null, 'phone_e164_libphonenumber_v1',
     'model-x', 'model-x', 'flagged', 0.4, 'call 555-01'),
    ('1c000000-0000-0000-0000-0000000002c0', 'c0000000-0000-0000-0000-00000000000c', 'ec000000-0000-0000-0000-0000000000ec',
     'phone_number', 'call 555-01', null, 'phone_e164_libphonenumber_v1',
     'model-x', 'model-x', 'flagged', 0.4, 'call 555-01')
$q$);

select gsin_test.expect_ok('service_role inserts exact_match and similarity_lead relationships', $q$
  insert into public.relationships
    (id, report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
     shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm)
  values
    ('7a000000-0000-0000-0000-0000000000ab', 'a0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
     '1a000000-0000-0000-0000-0000000001a0', '1b000000-0000-0000-0000-0000000001b0', 'exact_match',
     'https://novatrade-capital.com/invest', 1.0, 'url_canonicalization_v1', null),
    ('7b000000-0000-0000-0000-0000000000bc', 'b0000000-0000-0000-0000-00000000000b', 'c0000000-0000-0000-0000-00000000000c',
     '1b000000-0000-0000-0000-0000000002b0', '1c000000-0000-0000-0000-0000000001c0', 'similarity_lead',
     'https://novatrade-investments.net/portal', 0.85, 'url_canonicalization_v1', 'url_tld_subdomain_v1')
$q$);

select gsin_test.expect_ok('service_role inserts corroboration evidence (independent and failed)', $q$
  insert into public.indicator_corroboration_evidence
    (indicator_id, supporting_indicator_id, is_independent, independence_failure_reason)
  values
    ('1a000000-0000-0000-0000-0000000001a0', '1b000000-0000-0000-0000-0000000001b0', false, 'same_analyst')
$q$);

select gsin_test.expect_ok('service_role inserts investigation report and sources', $q$
  insert into public.investigation_reports (id, created_by_analyst_id, title, summary_text, cited_indicator_ids, cited_report_ids, disclaimer)
  values ('9a000000-0000-0000-0000-00000000009a', '11111111-1111-1111-1111-111111111111', 'Inv 1',
          'Summary [[report:a]]', '["1a000000-0000-0000-0000-0000000001a0"]', '["a0000000-0000-0000-0000-00000000000a"]',
          'Findings are leads, not legal determinations.');
  insert into public.investigation_report_sources (investigation_report_id, scam_report_id) values
    ('9a000000-0000-0000-0000-00000000009a', 'a0000000-0000-0000-0000-00000000000a'),
    ('9a000000-0000-0000-0000-00000000009a', 'b0000000-0000-0000-0000-00000000000b')
$q$);

-- ---------------------------------------------------------------------------
-- Seed keys
-- ---------------------------------------------------------------------------
select gsin_test.expect_value('multiple NULL seed_keys are allowed',
  $q$ select count(*)::text from public.scam_reports where seed_key is null $q$, '2');

select gsin_test.expect_error('duplicate seed_key rejected', $q$
  insert into public.scam_reports (analyst_id, title, description, seed_key)
  values ('11111111-1111-1111-1111-111111111111', 'Dup', 'Dup', 'seed:report:A')
$q$, '23505');

select gsin_test.expect_error('blank seed_key rejected', $q$
  insert into public.scam_reports (analyst_id, title, description, seed_key)
  values ('11111111-1111-1111-1111-111111111111', 'Blank', 'Blank', '   ')
$q$, '23514');

select gsin_test.expect_ok('ON CONFLICT (seed_key) upsert works (Task 11 idempotency)', $q$
  insert into public.scam_reports (analyst_id, title, description, seed_key)
  values ('11111111-1111-1111-1111-111111111111', 'Report A v2', 'Narrative A', 'seed:report:A')
  on conflict (seed_key) do update set title = excluded.title
$q$);

select gsin_test.expect_value('upsert updated the existing seeded row, no duplicate',
  $q$ select string_agg(title, ',') from public.scam_reports where seed_key = 'seed:report:A' $q$, 'Report A v2');

-- ---------------------------------------------------------------------------
-- Report / evidence / indicator constraints
-- ---------------------------------------------------------------------------
select gsin_test.expect_error('whitespace-only description rejected', $q$
  insert into public.scam_reports (analyst_id, title, description)
  values ('11111111-1111-1111-1111-111111111111', 'T', E' \t\n ')
$q$, '23514', 'scam_reports_description_not_blank');

select gsin_test.expect_error('description over 10,000 chars rejected', $q$
  insert into public.scam_reports (analyst_id, title, description)
  values ('11111111-1111-1111-1111-111111111111', 'T', repeat('x', 10001))
$q$, '23514', 'scam_reports_description_max_length');

select gsin_test.expect_error('disallowed evidence MIME type rejected', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash)
  values ('a0000000-0000-0000-0000-00000000000a', 'x.exe', 'evidence/a/x.exe', 'application/x-msdownload', 10, repeat('d', 64))
$q$, '23514', 'evidence_files_mime_type_allowed');

select gsin_test.expect_error('evidence over 10 MB rejected', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash)
  values ('a0000000-0000-0000-0000-00000000000a', 'big.pdf', 'evidence/a/big.pdf', 'application/pdf', 10485761, repeat('d', 64))
$q$, '23514', 'evidence_files_size_bytes_range');

select gsin_test.expect_error('malformed content_hash rejected', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash)
  values ('a0000000-0000-0000-0000-00000000000a', 'y.txt', 'evidence/a/y.txt', 'text/plain', 10, 'ABC')
$q$, '23514', 'evidence_files_content_hash_sha256');

select gsin_test.expect_error('indicator evidence file from another report rejected', $q$
  insert into public.indicators (report_id, evidence_file_id, indicator_type, raw_value, normalized_value,
                                 normalization_rule, extraction_method, original_extraction_value)
  values ('a0000000-0000-0000-0000-00000000000a', 'eb000000-0000-0000-0000-0000000000eb', 'url',
          'https://x.example', 'https://x.example', 'url_canonicalization_v1', 'seed_script', 'https://x.example')
$q$, '23503', 'indicators_evidence_file_same_report_fkey');

select gsin_test.expect_error('manual_entry without analyst rejected', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalized_value,
                                 normalization_rule, extraction_method)
  values ('a0000000-0000-0000-0000-00000000000a', 'url', 'https://x.example', 'https://x.example',
          'url_canonicalization_v1', 'manual_entry')
$q$, '23514', 'indicators_manual_entry_provenance');

select gsin_test.expect_error('confidence_score outside [0,1] rejected', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalized_value,
                                 normalization_rule, extraction_method, confidence_score)
  values ('a0000000-0000-0000-0000-00000000000a', 'url', 'https://x.example', 'https://x.example',
          'url_canonicalization_v1', 'model-x', 1.5)
$q$, '23514', 'indicators_confidence_score_range');

-- ---------------------------------------------------------------------------
-- Unnormalizable indicators (normalized_value NULL)
-- ---------------------------------------------------------------------------
select gsin_test.expect_value('unparseable indicator keeps raw and original extraction value',
  $q$ select raw_value || '|' || original_extraction_value || '|' || coalesce(normalized_value, 'NULL')
      from public.indicators where id = '1a000000-0000-0000-0000-0000000003a0' $q$,
  'call 555-01|call 555-01|NULL');

select gsin_test.expect_error('NULL normalized_value must be flagged', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalized_value, normalization_rule,
                                 extraction_method, review_status)
  values ('a0000000-0000-0000-0000-00000000000a', 'phone_number', 'garbage', null,
          'phone_e164_libphonenumber_v1', 'model-x', 'pending')
$q$, '23514', 'indicators_unnormalized_must_be_flagged');

select gsin_test.expect_error('blank normalized_value rejected (no empty-string pseudo-NULL)', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalized_value, normalization_rule,
                                 extraction_method, review_status)
  values ('a0000000-0000-0000-0000-00000000000a', 'phone_number', 'garbage', '',
          'phone_e164_libphonenumber_v1', 'model-x', 'flagged')
$q$, '23514', 'indicators_normalized_value_not_blank');

select gsin_test.expect_value('NULL normalized values never equal each other in an exact-match join',
  $q$ select count(*)::text from public.indicators a join public.indicators b
        on a.indicator_type = b.indicator_type and a.normalized_value = b.normalized_value
       and a.report_id < b.report_id
      where a.indicator_type = 'phone_number' $q$, '0');

select gsin_test.expect_error('relationship on unnormalized indicators rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000003a0', '1c000000-0000-0000-0000-0000000002c0', 'exact_match',
          'call 555-01', 'phone_e164_libphonenumber_v1')
$q$, '23514', 'indicators without a normalized value');

select gsin_test.expect_error('exact_match on different normalized values rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'exact_match',
          'https://novatrade-capital.com/invest', 'url_canonicalization_v1')
$q$, '23514', 'exact_match requires identical normalized values');

select gsin_test.expect_error('relationship across different indicator types rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm)
  values ('a0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
          '1a000000-0000-0000-0000-0000000002a0', '1b000000-0000-0000-0000-0000000002b0', 'similarity_lead',
          'x', 0.5, 'url_canonicalization_v1', 'url_tld_subdomain_v1')
$q$, '23514', 'same indicator_type');

select gsin_test.expect_ok('service_role adds a second URL indicator to C equal to A''s URL', $q$
  insert into public.indicators (id, report_id, evidence_file_id, indicator_type, raw_value, normalized_value,
                                 normalization_rule, extraction_method, original_extraction_value)
  values ('1c000000-0000-0000-0000-0000000003c0', 'c0000000-0000-0000-0000-00000000000c', 'ec000000-0000-0000-0000-0000000000ec',
          'url', 'https://novatrade-capital.com/invest', 'https://novatrade-capital.com/invest',
          'url_canonicalization_v1', 'seed_script', 'https://novatrade-capital.com/invest')
$q$);

select gsin_test.expect_error('similarity_lead on identical normalized values rejected (distinct pair)', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000003c0', 'similarity_lead',
          'https://novatrade-capital.com/invest', 0.9, 'url_canonicalization_v1', 'url_tld_subdomain_v1')
$q$, '23514', 'identical normalized values are an exact_match');

select gsin_test.expect_error('exact_match with mismatched shared value rejected (distinct pair)', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000003c0', 'exact_match',
          'https://something-else.example', 'url_canonicalization_v1')
$q$, '23514', 'exact_match requires identical normalized values');

select gsin_test.expect_error('flagging cannot be cleared while normalized_value is NULL', $q$
  update public.indicators set review_status = 'reviewed' where id = '1a000000-0000-0000-0000-0000000003a0'
$q$, '23514', 'indicators_unnormalized_must_be_flagged');

-- ---------------------------------------------------------------------------
-- Relationship integrity (Property 13, Requirement 3.2)
-- ---------------------------------------------------------------------------
select gsin_test.expect_error('duplicate relationship rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
          '1a000000-0000-0000-0000-0000000001a0', '1b000000-0000-0000-0000-0000000001b0', 'exact_match',
          'https://novatrade-capital.com/invest', 'url_canonicalization_v1')
$q$, '23505', 'relationships_unique_pair');

select gsin_test.expect_error('mirrored (B,A) relationship rejected by canonical ordering', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('b0000000-0000-0000-0000-00000000000b', 'a0000000-0000-0000-0000-00000000000a',
          '1b000000-0000-0000-0000-0000000001b0', '1a000000-0000-0000-0000-0000000001a0', 'exact_match',
          'https://novatrade-capital.com/invest', 'url_canonicalization_v1')
$q$, '23514', 'ordered_reports');

select gsin_test.expect_error('self-relationship rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-00000000000a',
          '1a000000-0000-0000-0000-0000000001a0', '1a000000-0000-0000-0000-0000000002a0', 'exact_match',
          'x', 'url_canonicalization_v1')
$q$, '23514');

select gsin_test.expect_error('indicator not belonging to its report rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'exact_match',
          'x', 'url_canonicalization_v1')
$q$, '23503', 'relationships_indicator_b_belongs_to_report_b_fkey');

select gsin_test.expect_error('exact_match with similarity_algorithm rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule, similarity_algorithm)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'exact_match',
          'x', 'url_canonicalization_v1', 'algo')
$q$, '23514', 'metadata_completeness');

select gsin_test.expect_error('similarity_lead without similarity_algorithm rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, similarity_score, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'similarity_lead',
          'x', 0.8, 'url_canonicalization_v1')
$q$, '23514', 'metadata_completeness');

select gsin_test.expect_error('exact_match with score <> 1.0 rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, similarity_score, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'exact_match',
          'x', 0.9, 'url_canonicalization_v1')
$q$, '23514', 'similarity_score_matches_type');

select gsin_test.expect_error('similarity_lead with score 1.0 rejected', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'similarity_lead',
          'x', 1.0, 'url_canonicalization_v1', 'algo')
$q$, '23514', 'similarity_score_matches_type');

select gsin_test.expect_error('similarity_lead can never be corroborated', $q$
  update public.relationships set corroboration_level = 'corroborated'
  where id = '7b000000-0000-0000-0000-0000000000bc'
$q$, '23514', 'similarity_lead_never_corroborated');

select gsin_test.expect_error('corroboration evidence: failed check without reason rejected', $q$
  insert into public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id, is_independent)
  values ('1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', false)
$q$, '23514', 'ice_failure_reason_consistent');

select gsin_test.expect_error('corroboration evidence: unknown reason rejected', $q$
  insert into public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id, is_independent, independence_failure_reason)
  values ('1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', false, 'looks_similar')
$q$, '23514', 'ice_failure_reason_consistent');

select gsin_test.expect_error('corroboration evidence: indicator cannot support itself', $q$
  insert into public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id, is_independent)
  values ('1a000000-0000-0000-0000-0000000001a0', '1a000000-0000-0000-0000-0000000001a0', true)
$q$, '23514', 'ice_distinct_indicators');

-- ---------------------------------------------------------------------------
-- Provenance immutability (Task 2.2) — enforced even for service_role
-- ---------------------------------------------------------------------------
select gsin_test.expect_error('indicator original_extraction_value is immutable', $q$
  update public.indicators set original_extraction_value = 'tampered'
  where id = '1a000000-0000-0000-0000-0000000001a0'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_error('indicator extraction_method is immutable', $q$
  update public.indicators set extraction_method = 'manual_entry'
  where id = '1a000000-0000-0000-0000-0000000001a0'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_error('indicator extraction_model_id is immutable', $q$
  update public.indicators set extraction_model_id = 'other-model'
  where id = '1a000000-0000-0000-0000-0000000001a0'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_error('indicator extraction_timestamp is immutable', $q$
  update public.indicators set extraction_timestamp = now() - interval '1 day'
  where id = '1a000000-0000-0000-0000-0000000001a0'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_error('indicator extracted_by_analyst_id is immutable', $q$
  update public.indicators set extracted_by_analyst_id = '22222222-2222-2222-2222-222222222222'
  where id = '1a000000-0000-0000-0000-0000000002a0'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_error('indicator source report is immutable', $q$
  update public.indicators set report_id = 'b0000000-0000-0000-0000-00000000000b', evidence_file_id = null
  where id = '1a000000-0000-0000-0000-0000000002a0'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_ok('indicator correction (raw/normalized value, review, corroboration) allowed', $q$
  update public.indicators
     set raw_value = 'https://NovaTrade-Capital.com/invest', normalized_value = 'https://novatrade-capital.com/invest',
         review_status = 'reviewed', corroboration_level = 'human-reviewed'
   where id = '1a000000-0000-0000-0000-0000000001a0'
$q$);

select gsin_test.expect_value('original extraction value retained after correction (Property 9)',
  $q$ select original_extraction_value from public.indicators where id = '1a000000-0000-0000-0000-0000000001a0' $q$,
  'https://novatrade-capital.com/invest');

select gsin_test.expect_error('relationship provenance (shared value) is immutable', $q$
  update public.relationships set shared_normalized_value = 'other'
  where id = '7a000000-0000-0000-0000-0000000000ab'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_error('relationship type is immutable', $q$
  update public.relationships set relationship_type = 'similarity_lead', similarity_score = 0.5, similarity_algorithm = 'algo'
  where id = '7a000000-0000-0000-0000-0000000000ab'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_ok('relationship review_status / corroboration_level updatable', $q$
  update public.relationships set review_status = 'disputed', corroboration_level = 'disputed'
  where id = '7a000000-0000-0000-0000-0000000000ab'
$q$);

select gsin_test.expect_error('evidence content_hash is immutable', $q$
  update public.evidence_files set content_hash = repeat('f', 64)
  where id = 'ea000000-0000-0000-0000-0000000000ea'
$q$, 'P0001', 'provenance fields are immutable');

select gsin_test.expect_ok('evidence extraction_status updatable', $q$
  update public.evidence_files set extraction_status = 'failed', extraction_error = 'corrupt'
  where id = 'ea000000-0000-0000-0000-0000000000ea'
$q$);

select gsin_test.expect_error('report author (analyst_id) is immutable', $q$
  update public.scam_reports set analyst_id = '22222222-2222-2222-2222-222222222222'
  where id = 'a0000000-0000-0000-0000-00000000000a'
$q$, 'P0001', 'provenance fields are immutable');

-- ---------------------------------------------------------------------------
-- Deletion protection (Requirement 8.4)
-- ---------------------------------------------------------------------------
select gsin_test.expect_error('report with indicators/relationships cannot be deleted', $q$
  delete from public.scam_reports where id = 'a0000000-0000-0000-0000-00000000000a'
$q$, '23503');

select gsin_test.expect_error('indicator referenced by a relationship cannot be deleted', $q$
  delete from public.indicators where id = '1a000000-0000-0000-0000-0000000001a0'
$q$, '23503');

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------
select gsin_test.expect_ok('service_role appends audit entries (analysts and system entry)', $q$
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, performed_at) values
    ('22222222-2222-2222-2222-222222222222', 'confirm_indicator', 'indicators', '1c000000-0000-0000-0000-0000000001c0', default),
    (null, 'auto_corroborate', 'indicators', '1c000000-0000-0000-0000-0000000001c0', default),
    ('11111111-1111-1111-1111-111111111111', 'dispute_relationship', 'relationships',
     '7a000000-0000-0000-0000-0000000000ab', '2000-01-01T00:00:00Z')
$q$);

select gsin_test.expect_value('audit performed_at is server time, even if service_role supplies one',
  $q$ select (performed_at = now())::text from public.analyst_audit_log
      where action_type = 'dispute_relationship' $q$, 'true');

select gsin_test.expect_value('service_role reads all audit entries',
  $q$ select count(*)::text from public.analyst_audit_log $q$, '3');

select gsin_test.expect_error('service_role cannot UPDATE audit log', $q$
  update public.analyst_audit_log set action_type = 'x'
$q$, '42501');

select gsin_test.expect_error('service_role cannot DELETE audit log', $q$
  delete from public.analyst_audit_log
$q$, '42501');

reset role;

select gsin_test.expect_error('even the owner cannot UPDATE audit log (trigger)', $q$
  update public.analyst_audit_log set action_type = 'x'
$q$, 'P0001', 'append-only');

select gsin_test.expect_error('even the owner cannot DELETE audit log (trigger)', $q$
  delete from public.analyst_audit_log
$q$, 'P0001', 'append-only');

select gsin_test.expect_error('even the owner cannot TRUNCATE audit log (trigger)', $q$
  truncate public.analyst_audit_log
$q$, 'P0001', 'append-only');

-- ---------------------------------------------------------------------------
-- RLS: anon
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select gsin_test.expect_error('anon cannot read scam_reports',  $q$ select 1 from public.scam_reports $q$, '42501');
select gsin_test.expect_error('anon cannot read indicators',    $q$ select 1 from public.indicators $q$, '42501');
select gsin_test.expect_error('anon cannot read relationships', $q$ select 1 from public.relationships $q$, '42501');
select gsin_test.expect_error('anon cannot read evidence_files', $q$ select 1 from public.evidence_files $q$, '42501');
select gsin_test.expect_error('anon cannot read audit log',     $q$ select 1 from public.analyst_audit_log $q$, '42501');
select gsin_test.expect_error('anon cannot read investigation_reports', $q$ select 1 from public.investigation_reports $q$, '42501');
select gsin_test.expect_error('anon cannot insert scam_reports', $q$
  insert into public.scam_reports (analyst_id, title, description)
  values ('11111111-1111-1111-1111-111111111111', 'T', 'D')
$q$, '42501');
select gsin_test.expect_error('anon cannot insert evidence metadata', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash)
  values ('a0000000-0000-0000-0000-00000000000a', 'x.txt', 'evidence/a/anon.txt', 'text/plain', 5, repeat('e', 64))
$q$, '42501');
select gsin_test.expect_error('anon cannot insert audit entries', $q$
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id)
  values (null, 'x', 'indicators', '1a000000-0000-0000-0000-0000000001a0')
$q$, '42501');
select gsin_test.expect_error('anon cannot read corroboration evidence', $q$ select 1 from public.indicator_corroboration_evidence $q$, '42501');
select gsin_test.expect_error('anon cannot read investigation report sources', $q$ select 1 from public.investigation_report_sources $q$, '42501');

reset role;

-- ---------------------------------------------------------------------------
-- RLS: authenticated Analyst 1
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select gsin_test.expect_value('analyst reads all reports (incl. other analysts)',
  $q$ select count(*)::text from public.scam_reports $q$, '3');
select gsin_test.expect_value('analyst reads all indicators',
  $q$ select count(*)::text from public.indicators $q$, '8');
select gsin_test.expect_value('analyst reads all relationships',
  $q$ select count(*)::text from public.relationships $q$, '2');
select gsin_test.expect_value('analyst reads evidence metadata',
  $q$ select count(*)::text from public.evidence_files $q$, '3');
select gsin_test.expect_value('analyst reads corroboration evidence',
  $q$ select count(*)::text from public.indicator_corroboration_evidence $q$, '1');
select gsin_test.expect_value('analyst reads investigation reports',
  $q$ select count(*)::text from public.investigation_reports $q$, '1');
select gsin_test.expect_value('analyst reads investigation report sources',
  $q$ select count(*)::text from public.investigation_report_sources $q$, '2');

select gsin_test.expect_ok('analyst inserts own report', $q$
  insert into public.scam_reports (id, analyst_id, title, description)
  values ('d0000000-0000-0000-0000-00000000000d', '11111111-1111-1111-1111-111111111111', 'Mine', 'My report')
$q$);

select gsin_test.expect_error('analyst cannot insert report attributed to another analyst', $q$
  insert into public.scam_reports (analyst_id, title, description)
  values ('22222222-2222-2222-2222-222222222222', 'Spoof', 'Spoofed author')
$q$, '42501', 'row-level security');

select gsin_test.expect_error('analyst cannot claim a seed_key', $q$
  insert into public.scam_reports (analyst_id, title, description, seed_key)
  values ('11111111-1111-1111-1111-111111111111', 'Squat', 'Seed key squatting', 'seed:report:B')
$q$, '42501', 'row-level security');

select gsin_test.expect_error('analyst cannot update reports', $q$
  update public.scam_reports set title = 'x' where id = 'd0000000-0000-0000-0000-00000000000d'
$q$, '42501');

select gsin_test.expect_error('analyst cannot delete reports', $q$
  delete from public.scam_reports where id = 'd0000000-0000-0000-0000-00000000000d'
$q$, '42501');

select gsin_test.expect_error('analyst cannot insert evidence metadata, even for own report', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash)
  values ('d0000000-0000-0000-0000-00000000000d', 'mine.txt', 'evidence/d/1.txt', 'text/plain', 5, repeat('e', 64))
$q$, '42501', 'permission denied');

select gsin_test.expect_error('analyst cannot insert evidence metadata for another analyst''s report', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash)
  values ('c0000000-0000-0000-0000-00000000000c', 'x.txt', 'evidence/c/x.txt', 'text/plain', 5, repeat('e', 64))
$q$, '42501', 'permission denied');

select gsin_test.expect_error('analyst cannot update evidence metadata', $q$
  update public.evidence_files set extraction_status = 'succeeded'
$q$, '42501', 'permission denied');

select gsin_test.expect_error('analyst cannot delete evidence metadata', $q$
  delete from public.evidence_files
$q$, '42501', 'permission denied');

select gsin_test.expect_error('analyst cannot insert indicators (service-role only)', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalized_value, normalization_rule,
                                 extraction_method, extracted_by_analyst_id)
  values ('d0000000-0000-0000-0000-00000000000d', 'url', 'https://x.example', 'https://x.example',
          'url_canonicalization_v1', 'manual_entry', '11111111-1111-1111-1111-111111111111')
$q$, '42501');

select gsin_test.expect_error('analyst cannot update indicators (corroboration level)', $q$
  update public.indicators set corroboration_level = 'corroborated'
$q$, '42501');

select gsin_test.expect_error('analyst cannot insert relationships', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
                                    shared_normalized_value, normalization_rule)
  values ('a0000000-0000-0000-0000-00000000000a', 'c0000000-0000-0000-0000-00000000000c',
          '1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', 'exact_match',
          'x', 'url_canonicalization_v1')
$q$, '42501');

select gsin_test.expect_error('analyst cannot update relationships', $q$
  update public.relationships set corroboration_level = 'human-reviewed'
$q$, '42501');

select gsin_test.expect_error('analyst cannot insert corroboration evidence', $q$
  insert into public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id, is_independent)
  values ('1a000000-0000-0000-0000-0000000001a0', '1c000000-0000-0000-0000-0000000001c0', true)
$q$, '42501');

select gsin_test.expect_error('analyst cannot insert investigation reports directly', $q$
  insert into public.investigation_reports (created_by_analyst_id, title, summary_text, disclaimer)
  values ('11111111-1111-1111-1111-111111111111', 'T', 'S', 'D')
$q$, '42501');

select gsin_test.expect_error('analyst cannot insert own audit entry (service-role only)', $q$
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id)
  values ('11111111-1111-1111-1111-111111111111', 'confirm_indicator', 'indicators', '1a000000-0000-0000-0000-0000000001a0')
$q$, '42501', 'permission denied');

select gsin_test.expect_error('analyst cannot write audit entries as another analyst', $q$
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id)
  values ('22222222-2222-2222-2222-222222222222', 'confirm_indicator', 'indicators', '1c000000-0000-0000-0000-0000000001c0')
$q$, '42501', 'permission denied');

select gsin_test.expect_error('analyst cannot write system (NULL analyst) audit entries', $q$
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id)
  values (null, 'auto_corroborate', 'indicators', '1c000000-0000-0000-0000-0000000001c0')
$q$, '42501', 'permission denied');

select gsin_test.expect_value('analyst reads only own audit entries',
  $q$ select string_agg(action_type, ',') from public.analyst_audit_log $q$, 'dispute_relationship');

select gsin_test.expect_error('analyst cannot update audit log', $q$
  update public.analyst_audit_log set action_type = 'x'
$q$, '42501');

select gsin_test.expect_error('analyst cannot delete audit log', $q$
  delete from public.analyst_audit_log
$q$, '42501');

reset role;

-- ---------------------------------------------------------------------------
-- Cascade: deleting an investigation report removes only its source links
-- ---------------------------------------------------------------------------
set local role service_role;

select gsin_test.expect_ok('service_role deletes investigation report', $q$
  delete from public.investigation_reports where id = '9a000000-0000-0000-0000-00000000009a'
$q$);

select gsin_test.expect_value('investigation report sources cascaded; scam reports kept',
  $q$ select (select count(*) from public.investigation_report_sources)::text || '/' ||
            (select count(*) from public.scam_reports)::text $q$, '0/4');

reset role;

do $$ begin raise notice 'ALL GSIN DATABASE CHECKS PASSED'; end $$;

rollback;

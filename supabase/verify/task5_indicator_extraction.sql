-- GSIN Task 5 — database verification (single session, rolled back): pending
-- normalization, report extraction status, idempotent AI indicator recording,
-- confidence flagging (Property 11), provenance completeness (Property 5), manual entry,
-- edit with preserved original (Property 9) and audit trail, and access control.
-- Concurrent duplicate recording is verified by scripts/verify-db.mjs.

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'analyst1@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'analyst2@example.test');

-- ===========================================================================
-- Report extraction status is server-controlled
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select gsin_test.expect_ok('analyst inserts a report trying to pre-set extraction_status', $q$
  insert into public.scam_reports (id, analyst_id, title, description, extraction_status, extraction_error)
  values ('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111',
          'Report', 'Narrative', 'succeeded', 'forged')
$q$);
select gsin_test.expect_value('insert trigger forces a clean pending state',
  $q$ select extraction_status || '|' || coalesce(extraction_error, '<null>')
      from public.scam_reports where id = 'a5000000-0000-0000-0000-0000000000a5' $q$, 'pending|<null>');
select gsin_test.expect_error('analyst cannot update extraction_status',
  $q$ update public.scam_reports set extraction_status = 'succeeded' $q$, '42501', 'permission denied');
select gsin_test.expect_error('analyst cannot call record_ai_indicators',
  $q$ select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'model-x', '[]') $q$, '42501');
select gsin_test.expect_error('analyst cannot call add_manual_indicator directly', $q$
  select public.add_manual_indicator('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111', 'url', 'https://x')
$q$, '42501');
select gsin_test.expect_error('analyst cannot call edit_indicator directly',
  $q$ select public.edit_indicator(gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'x') $q$, '42501');
select gsin_test.expect_error('analyst cannot insert indicators directly', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalization_rule, extraction_method)
  values ('a5000000-0000-0000-0000-0000000000a5', 'url', 'https://x', 'pending_normalization', 'model-x')
$q$, '42501', 'permission denied');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot call record_report_manual_indicators',
  $q$ select public.record_report_manual_indicators('a5000000-0000-0000-0000-0000000000a5') $q$, '42501');
reset role;

-- Fixtures: evidence for report a5 and a second report (analyst 2) with its own evidence.
insert into public.scam_reports (id, analyst_id, title, description, manual_urls, manual_phones)
values ('b5000000-0000-0000-0000-0000000000b5', '22222222-2222-2222-2222-222222222222', 'Other', 'Other',
        array['https://novatrade-capital.com/invest'], array['+1 555 0147']);
insert into public.evidence_files (id, report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
values ('ea500000-0000-0000-0000-0000000000a5', 'a5000000-0000-0000-0000-0000000000a5', 'chat.txt', 'a5/chat.txt', 'text/plain', 10, repeat('a', 64), 'direct_text'),
       ('eb500000-0000-0000-0000-0000000000b5', 'b5000000-0000-0000-0000-0000000000b5', 'other.txt', 'b5/other.txt', 'text/plain', 10, repeat('b', 64), 'direct_text');

-- ===========================================================================
-- Pending normalization constraint
-- ===========================================================================
set local role service_role;
select gsin_test.expect_ok('NULL normalized_value allowed while normalization is pending (not flagged)', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalization_rule, extraction_method,
                                 extraction_model_id, review_status, confidence_score, original_extraction_value)
  values ('a5000000-0000-0000-0000-0000000000a5', 'url', 'https://pending.example', 'pending_normalization',
          'model-x', 'model-x', 'pending', 0.9, 'https://pending.example')
$q$);
select gsin_test.expect_error('pending_normalization cannot carry a normalized value', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalized_value, normalization_rule,
                                 extraction_method, original_extraction_value)
  values ('a5000000-0000-0000-0000-0000000000a5', 'url', 'https://y', 'https://y', 'pending_normalization', 'model-x', 'https://y')
$q$, '23514', 'indicators_pending_normalization_has_no_value');
select gsin_test.expect_error('NULL normalized_value with a real rule must still be flagged', $q$
  insert into public.indicators (report_id, indicator_type, raw_value, normalization_rule, extraction_method,
                                 review_status, original_extraction_value)
  values ('a5000000-0000-0000-0000-0000000000a5', 'phone_number', 'garbage', 'phone_e164_libphonenumber_v1',
          'model-x', 'pending', 'garbage')
$q$, '23514', 'indicators_unnormalized_must_be_flagged_or_pending');

-- ===========================================================================
-- record_ai_indicators: provenance, flagging, idempotency, validation
-- ===========================================================================
select gsin_test.expect_value('records AI indicators and returns the inserted count', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model', $j$[
    {"type": "url", "value": "https://novatrade-capital.com/invest", "confidence": 0.93, "evidence_file_id": "ea500000-0000-0000-0000-0000000000a5"},
    {"type": "phone_number", "value": "+1 555 0147", "confidence": 0.42, "evidence_file_id": null},
    {"type": "company_identity", "value": "NovaTrade Capital LLC", "confidence": 0.5, "evidence_file_id": null}
  ]$j$)::text $q$, '3');

select gsin_test.expect_value('Property 11: confidence < 0.5 flagged, ≥ 0.5 not flagged; all unverified',
  $q$ select string_agg(indicator_type || ':' || review_status || ':' || corroboration_level, ',' order by indicator_type)
      from public.indicators where extraction_model_id = 'gpt-test-model' $q$,
  'url:pending:unverified,phone_number:flagged:unverified,company_identity:pending:unverified');

select gsin_test.expect_value('Property 5: every AI indicator has complete provenance', $q$
  select count(*)::text from public.indicators
  where extraction_model_id = 'gpt-test-model'
    and report_id is not null and extraction_method = 'gpt-test-model' and extraction_timestamp is not null
    and review_status is not null and confidence_score is not null
    and original_extraction_value = raw_value and normalization_rule = 'pending_normalization'
    and normalized_value is null and extracted_by_analyst_id is null $q$, '3');

select gsin_test.expect_value('retry with the same output inserts nothing (idempotent)', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model', $j$[
    {"type": "url", "value": "https://novatrade-capital.com/invest", "confidence": 0.93, "evidence_file_id": "ea500000-0000-0000-0000-0000000000a5"},
    {"type": "phone_number", "value": "+1 555 0147", "confidence": 0.42, "evidence_file_id": null}
  ]$j$)::text $q$, '0');
select gsin_test.expect_value('a different model re-extracting the same value does not duplicate it', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'other-model', $j$[
    {"type": "company_identity", "value": "NovaTrade Capital LLC", "confidence": 0.99, "evidence_file_id": null}
  ]$j$)::text $q$, '0');
select gsin_test.expect_value('the same value from a different source is a distinct indicator', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model', $j$[
    {"type": "url", "value": "https://novatrade-capital.com/invest", "confidence": 0.8, "evidence_file_id": null}
  ]$j$)::text $q$, '1');

select gsin_test.expect_error('evidence from another report is rejected (composite FK)', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model', $j$[
    {"type": "url", "value": "https://elsewhere.example", "confidence": 0.8, "evidence_file_id": "eb500000-0000-0000-0000-0000000000b5"}
  ]$j$)
$q$, '23503', 'indicators_evidence_file_same_report_fkey');
select gsin_test.expect_error('unknown indicator type rejected', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model',
    '[{"type": "email", "value": "x@y", "confidence": 0.8, "evidence_file_id": null}]')
$q$, '22P02');
select gsin_test.expect_error('confidence outside [0,1] rejected', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model',
    '[{"type": "url", "value": "https://z", "confidence": 1.5, "evidence_file_id": null}]')
$q$, '22023', 'ai_indicator_invalid_row');
select gsin_test.expect_error('missing confidence rejected', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model',
    '[{"type": "url", "value": "https://z", "evidence_file_id": null}]')
$q$, '22023', 'ai_indicator_invalid_row');
select gsin_test.expect_error('reserved extraction methods cannot be used as a model id',
  $q$ select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'manual_entry', '[]') $q$,
  '22023', 'ai_indicator_invalid_model_id');
select gsin_test.expect_error('the whole batch is atomic (a bad row stores nothing)', $q$
  select public.record_ai_indicators('a5000000-0000-0000-0000-0000000000a5', 'gpt-test-model', $j$[
    {"type": "url", "value": "https://atomic.example", "confidence": 0.8, "evidence_file_id": null},
    {"type": "url", "value": "https://bad.example", "confidence": 7, "evidence_file_id": null}
  ]$j$)
$q$, '22023', 'ai_indicator_invalid_row');
select gsin_test.expect_value('nothing from the rejected batch persisted',
  $q$ select count(*)::text from public.indicators where raw_value = 'https://atomic.example' $q$, '0');

-- ===========================================================================
-- Manual URLs / phones from the report form → manual_entry indicators
-- ===========================================================================
select gsin_test.expect_value('report manual values become manual_entry indicators of the author',
  $q$ select public.record_report_manual_indicators('b5000000-0000-0000-0000-0000000000b5')::text $q$, '2');
select gsin_test.expect_value('they carry the author and the report submission time', $q$
  select string_agg(i.indicator_type || ':' || (i.extracted_by_analyst_id = r.analyst_id)::text || ':'
                    || (i.extraction_timestamp = r.created_at)::text, ',' order by i.indicator_type)
  from public.indicators i join public.scam_reports r on r.id = i.report_id
  where i.report_id = 'b5000000-0000-0000-0000-0000000000b5' $q$, 'url:true:true,phone_number:true:true');
select gsin_test.expect_value('re-running the conversion is idempotent',
  $q$ select public.record_report_manual_indicators('b5000000-0000-0000-0000-0000000000b5')::text $q$, '0');
select gsin_test.expect_value('an AI copy of a manually entered value is deduplicated', $q$
  select public.record_ai_indicators('b5000000-0000-0000-0000-0000000000b5', 'gpt-test-model',
    '[{"type": "phone_number", "value": "+1 555 0147", "confidence": 0.9, "evidence_file_id": null}]')::text $q$, '0');

-- ===========================================================================
-- Analyst manual entry and correction (owner only, audited)
-- ===========================================================================
select gsin_test.expect_value('owner adds a manual indicator',
  $q$ select public.add_manual_indicator('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111',
      'social_media_account', '@NovaTradeCapital', 'ea500000-0000-0000-0000-0000000000a5') ->> 'status' $q$, 'created');
select gsin_test.expect_value('manual entry provenance: manual_entry, analyst, no model, original kept', $q$
  select extraction_method || '|' || (extracted_by_analyst_id = '11111111-1111-1111-1111-111111111111')::text || '|'
         || coalesce(extraction_model_id, '<null>') || '|' || original_extraction_value
  from public.indicators where raw_value = '@NovaTradeCapital' $q$,
  'manual_entry|true|<null>|@NovaTradeCapital');
select gsin_test.expect_value('manual entry is audited with the analyst', $q$
  select count(*)::text from public.analyst_audit_log
  where action_type = 'add_manual_indicator' and analyst_id = '11111111-1111-1111-1111-111111111111' $q$, '1');
select gsin_test.expect_value('adding the same manual indicator twice reports a duplicate',
  $q$ select public.add_manual_indicator('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111',
      'social_media_account', '@NovaTradeCapital', 'ea500000-0000-0000-0000-0000000000a5') ->> 'status' $q$, 'duplicate');
select gsin_test.expect_error('another analyst cannot add indicators to the report', $q$
  select public.add_manual_indicator('a5000000-0000-0000-0000-0000000000a5', '22222222-2222-2222-2222-222222222222',
    'url', 'https://intruder.example')
$q$, '42501', 'indicator_forbidden');
select gsin_test.expect_error('manual entry cannot cite another report''s evidence', $q$
  select public.add_manual_indicator('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111',
    'url', 'https://x.example', 'eb500000-0000-0000-0000-0000000000b5')
$q$, '23503');

select gsin_test.expect_value('owner corrects an AI indicator', $q$
  select public.edit_indicator((select id from public.indicators where raw_value = '+1 555 0147'
                                and report_id = 'a5000000-0000-0000-0000-0000000000a5'),
    '11111111-1111-1111-1111-111111111111', '+1 555 0148') ->> 'status' $q$, 'updated');
select gsin_test.expect_value('Property 9: corrected value stored, original extraction retained, re-normalization pending', $q$
  select raw_value || '|' || original_extraction_value || '|' || normalization_rule || '|' || review_status
         || '|' || extraction_method
  from public.indicators where report_id = 'a5000000-0000-0000-0000-0000000000a5' and original_extraction_value = '+1 555 0147' $q$,
  '+1 555 0148|+1 555 0147|pending_normalization|reviewed|gpt-test-model');
select gsin_test.expect_value('the edit is audited with before/after state', $q$
  select (before_state ->> 'raw_value') || '>' || (after_state ->> 'raw_value')
  from public.analyst_audit_log where action_type = 'edit_indicator' $q$, '+1 555 0147>+1 555 0148');
select gsin_test.expect_value('an unchanged edit is a no-op (no extra audit entry)', $q$
  select public.edit_indicator((select id from public.indicators where original_extraction_value = '+1 555 0147'
                                and report_id = 'a5000000-0000-0000-0000-0000000000a5'),
    '11111111-1111-1111-1111-111111111111', '+1 555 0148') ->> 'status' $q$, 'unchanged');
select gsin_test.expect_error('another analyst cannot edit the indicator', $q$
  select public.edit_indicator((select id from public.indicators where original_extraction_value = '+1 555 0147'
                                and report_id = 'a5000000-0000-0000-0000-0000000000a5'),
    '22222222-2222-2222-2222-222222222222', 'hijack')
$q$, '42501', 'indicator_forbidden');
select gsin_test.expect_error('blank corrections are rejected', $q$
  select public.edit_indicator((select id from public.indicators where original_extraction_value = '+1 555 0147'
                                and report_id = 'a5000000-0000-0000-0000-0000000000a5'),
    '11111111-1111-1111-1111-111111111111', '   ')
$q$, '22023', 'indicator_invalid_value');
reset role;

select gsin_test.expect_error('original extraction value remains immutable even for the owner role', $q$
  update public.indicators set original_extraction_value = 'tampered'
  where report_id = 'a5000000-0000-0000-0000-0000000000a5' and original_extraction_value = '+1 555 0147'
$q$, 'P0001', 'provenance fields are immutable');

-- ===========================================================================
-- Derived evidence text
-- ===========================================================================
set local role service_role;
select gsin_test.expect_ok('server stores derived evidence text',
  $q$ update public.evidence_files set extracted_text = 'chat transcript', extraction_status = 'succeeded'
      where id = 'ea500000-0000-0000-0000-0000000000a5' $q$);
select gsin_test.expect_error('derived text is size-capped', $q$
  update public.evidence_files set extracted_text = repeat('x', 50001) where id = 'ea500000-0000-0000-0000-0000000000a5'
$q$, '23514', 'evidence_files_extracted_text_max');
select gsin_test.expect_ok('server records the report extraction outcome', $q$
  update public.scam_reports set extraction_status = 'failed', extraction_error = 'EXTRACTION_MODEL is not configured', extraction_updated_at = now()
  where id = 'a5000000-0000-0000-0000-0000000000a5'
$q$);
select gsin_test.expect_error('invalid report extraction status rejected',
  $q$ update public.scam_reports set extraction_status = 'done' where id = 'a5000000-0000-0000-0000-0000000000a5' $q$,
  '23514', 'scam_reports_extraction_status_valid');
reset role;

-- ===========================================================================
-- AI extraction rate limiting
-- ===========================================================================
insert into public.scam_reports (id, analyst_id, title, description)
values ('c5000000-0000-0000-0000-0000000000c5', '11111111-1111-1111-1111-111111111111', 'Second', 'Second report');

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_error('analyst cannot read the rate-limit log',
  $q$ select 1 from public.ai_extraction_requests $q$, '42501');
select gsin_test.expect_error('analyst cannot consume quota directly (no self-reset or bypass)',
  $q$ select public.consume_ai_extraction_quota('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111') $q$, '42501');
reset role;

set local role service_role;
select gsin_test.expect_error('service_role cannot touch the rate-limit log directly (function only)',
  $q$ select 1 from public.ai_extraction_requests $q$, '42501');
select gsin_test.expect_value('per-report limit: three runs allowed', $q$
  select string_agg((public.consume_ai_extraction_quota('a5000000-0000-0000-0000-0000000000a5',
                       '11111111-1111-1111-1111-111111111111') ->> 'allowed'), ',')
  from generate_series(1, 3) $q$, 'true,true,true');
select gsin_test.expect_value('per-report limit: fourth run within 10 minutes refused with a retry time', $q$
  select (r ->> 'allowed') || '|' || (r ->> 'scope') || '|' || (r ->> 'retry_after_seconds')
  from (select public.consume_ai_extraction_quota('a5000000-0000-0000-0000-0000000000a5',
          '11111111-1111-1111-1111-111111111111') as r) q $q$, 'false|report|600');
select gsin_test.expect_value('a refused run is not recorded (limit cannot be pushed further out)', $q$
  select count(*)::text from public.consume_ai_extraction_quota('c5000000-0000-0000-0000-0000000000c5',
    '11111111-1111-1111-1111-111111111111', 3, 600, 4, 3600) r where (r ->> 'allowed') = 'true' $q$, '1');
select gsin_test.expect_value('per-analyst limit applies across reports', $q$
  select (r ->> 'allowed') || '|' || (r ->> 'scope')
  from (select public.consume_ai_extraction_quota('c5000000-0000-0000-0000-0000000000c5',
          '11111111-1111-1111-1111-111111111111', 3, 600, 4, 3600) as r) q $q$, 'false|analyst');
select gsin_test.expect_error('only the report author can consume its quota', $q$
  select public.consume_ai_extraction_quota('a5000000-0000-0000-0000-0000000000a5', '22222222-2222-2222-2222-222222222222')
$q$, '42501', 'ai_quota_forbidden');
select gsin_test.expect_error('limits must be positive', $q$
  select public.consume_ai_extraction_quota('a5000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111', 0)
$q$, '22023', 'ai_quota_invalid_limits');
reset role;

do $$ begin raise notice 'ALL TASK 5 DATABASE CHECKS PASSED'; end $$;

rollback;

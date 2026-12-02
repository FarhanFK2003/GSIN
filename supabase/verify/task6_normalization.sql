-- GSIN Task 6 — database verification (single session, rolled back):
-- apply_indicator_normalization access control, application, NULL → flagged, low-
-- confidence flags never cleared, stale-result protection, idempotency, provenance and
-- original-value preservation, and re-normalization after an Analyst correction.

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'analyst1@example.test');
insert into public.scam_reports (id, analyst_id, title, description)
values ('a6000000-0000-0000-0000-0000000000a6', '11111111-1111-1111-1111-111111111111', 'Report', 'Narrative');

set local role service_role;
select public.record_ai_indicators('a6000000-0000-0000-0000-0000000000a6', 'model-x', $j$[
  {"type": "url", "value": "HTTPS://NovaTrade-Capital.com/invest", "confidence": 0.9, "evidence_file_id": null},
  {"type": "phone_number", "value": "+1 555 0147", "confidence": 0.95, "evidence_file_id": null},
  {"type": "company_identity", "value": "NovaTrade Capital LLC", "confidence": 0.3, "evidence_file_id": null}
]$j$);
reset role;

create temporary table t_ind on commit drop as
  select indicator_type::text as kind, id from public.indicators where report_id = 'a6000000-0000-0000-0000-0000000000a6';
grant select on t_ind to service_role;

-- ===========================================================================
-- Access control
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_error('analyst cannot call apply_indicator_normalization (even as report owner)', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'HTTPS://NovaTrade-Capital.com/invest', 'https://evil.example/', 'url_canonicalization_v1')
$q$, '42501');
select gsin_test.expect_error('analyst cannot write normalized values directly',
  $q$ update public.indicators set normalized_value = 'x', normalization_rule = 'url_canonicalization_v1' $q$, '42501', 'permission denied');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot call apply_indicator_normalization',
  $q$ select public.apply_indicator_normalization(gen_random_uuid(), 'x', 'x', 'url_canonicalization_v1') $q$, '42501');
reset role;

-- ===========================================================================
-- Applying results
-- ===========================================================================
set local role service_role;
select gsin_test.expect_value('successful normalization is applied', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'HTTPS://NovaTrade-Capital.com/invest', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1') ->> 'status' $q$,
  'normalized');
select gsin_test.expect_value('normalized value and rule stored; raw, original and provenance untouched; not flagged', $q$
  select normalized_value || '|' || normalization_rule || '|' || raw_value || '|' || original_extraction_value
         || '|' || extraction_method || '|' || review_status
  from public.indicators where id = (select id from t_ind where kind = 'url') $q$,
  'https://novatrade-capital.com/invest|url_canonicalization_v1|HTTPS://NovaTrade-Capital.com/invest|HTTPS://NovaTrade-Capital.com/invest|model-x|pending');
select gsin_test.expect_value('re-applying the same result is a no-op (idempotent)', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'HTTPS://NovaTrade-Capital.com/invest', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1') ->> 'status' $q$,
  'unchanged');

select gsin_test.expect_value('unparseable value: stored NULL with the attempted rule and flagged', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'phone_number'),
    '+1 555 0147', null, 'phone_e164_libphonenumber_v1') ->> 'status' $q$, 'flagged');
select gsin_test.expect_value('flagged row keeps its raw value and high confidence', $q$
  select coalesce(normalized_value, '<null>') || '|' || normalization_rule || '|' || review_status || '|' || raw_value || '|' || confidence_score
  from public.indicators where id = (select id from t_ind where kind = 'phone_number') $q$,
  '<null>|phone_e164_libphonenumber_v1|flagged|+1 555 0147|0.95');
select gsin_test.expect_value('re-applying the unparseable result is a no-op',
  $q$ select public.apply_indicator_normalization((select id from t_ind where kind = 'phone_number'),
      '+1 555 0147', null, 'phone_e164_libphonenumber_v1') ->> 'status' $q$, 'unchanged');

select gsin_test.expect_value('normalization never clears a low-confidence flag', $q$
  select (public.apply_indicator_normalization((select id from t_ind where kind = 'company_identity'),
           'NovaTrade Capital LLC', 'novatrade capital llc', 'company_name_casefold_v1') ->> 'status')
         || '|' || (select review_status from public.indicators where id = (select id from t_ind where kind = 'company_identity')) $q$,
  'normalized|flagged');

select gsin_test.expect_value('a result computed for an older raw value is rejected as stale', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'https://some-older-value.example', 'https://some-older-value.example/', 'url_canonicalization_v1') ->> 'status' $q$, 'stale');
select gsin_test.expect_value('stale result changed nothing',
  $q$ select normalized_value from public.indicators where id = (select id from t_ind where kind = 'url') $q$,
  'https://novatrade-capital.com/invest');

select gsin_test.expect_error('the reserved pending marker cannot be applied as a rule', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'HTTPS://NovaTrade-Capital.com/invest', 'x', 'pending_normalization')
$q$, '22023', 'normalization_invalid_rule');
select gsin_test.expect_error('rule ids must be versioned identifiers', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'HTTPS://NovaTrade-Capital.com/invest', 'x', 'Drop Table; --')
$q$, '22023', 'normalization_invalid_rule');
select gsin_test.expect_error('blank normalized values are rejected', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'url'),
    'HTTPS://NovaTrade-Capital.com/invest', '   ', 'url_canonicalization_v1')
$q$, '22023', 'normalization_invalid_value');
select gsin_test.expect_value('unknown indicator reports not_found',
  $q$ select public.apply_indicator_normalization(gen_random_uuid(), 'x', 'x', 'url_canonicalization_v1') ->> 'status' $q$, 'not_found');
reset role;

-- Seed indicators are left to the seed script.
insert into public.indicators (id, report_id, indicator_type, raw_value, normalized_value, normalization_rule, extraction_method, original_extraction_value)
values ('5eed0000-0000-0000-0000-000000000006', 'a6000000-0000-0000-0000-0000000000a6', 'url', 'https://seed.example/',
        'https://seed.example/', 'url_canonicalization_v1', 'seed_script', 'https://seed.example/');
set local role service_role;
select gsin_test.expect_value('seed indicators are skipped',
  $q$ select public.apply_indicator_normalization('5eed0000-0000-0000-0000-000000000006', 'https://seed.example/', null, 'url_canonicalization_v1') ->> 'status' $q$,
  'skipped');

-- ===========================================================================
-- Re-normalization after an Analyst correction (Task 5 edit → Task 6 apply)
-- ===========================================================================
select gsin_test.expect_value('owner corrects the unparseable phone', $q$
  select public.edit_indicator((select id from t_ind where kind = 'phone_number'),
    '11111111-1111-1111-1111-111111111111', '+1 202 555 0147') ->> 'status' $q$, 'updated');
select gsin_test.expect_value('correction resets normalization to pending and marks reviewed', $q$
  select coalesce(normalized_value, '<null>') || '|' || normalization_rule || '|' || review_status
  from public.indicators where id = (select id from t_ind where kind = 'phone_number') $q$,
  '<null>|pending_normalization|reviewed');
select gsin_test.expect_value('the old normalization result is now stale', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'phone_number'),
    '+1 555 0147', null, 'phone_e164_libphonenumber_v1') ->> 'status' $q$, 'stale');
select gsin_test.expect_value('the corrected value is normalized', $q$
  select public.apply_indicator_normalization((select id from t_ind where kind = 'phone_number'),
    '+1 202 555 0147', '+12025550147', 'phone_e164_libphonenumber_v1') ->> 'status' $q$, 'normalized');
select gsin_test.expect_value('corrected indicator: E.164 value, original extraction preserved, reviewed (not flagged)', $q$
  select normalized_value || '|' || raw_value || '|' || original_extraction_value || '|' || review_status
  from public.indicators where id = (select id from t_ind where kind = 'phone_number') $q$,
  '+12025550147|+1 202 555 0147|+1 555 0147|reviewed');
reset role;

select gsin_test.expect_error('original extraction value stays immutable', $q$
  update public.indicators set original_extraction_value = '+12025550147'
  where id = (select id from t_ind where kind = 'phone_number')
$q$, 'P0001', 'provenance fields are immutable');

do $$ begin raise notice 'ALL TASK 6 DATABASE CHECKS PASSED'; end $$;

rollback;

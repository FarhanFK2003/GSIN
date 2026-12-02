-- GSIN Task 7 — database verification (single session, rolled back):
-- record_relationship / reevaluate_relationship access control, exact and lead recording,
-- canonical ordering, idempotency, independent ownership validation and rejection reasons,
-- re-evaluation to/from needs_review (audited, provenance immutable, no duplicates), reuse
-- of a stale row, conflict handling, the corroboration re-check flag, and matching_status.

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'analyst1@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'analyst2@example.test');
insert into public.scam_reports (id, analyst_id, title, description) values
  ('a7000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'R1', 'Narrative'),
  ('a7000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'R2', 'Narrative'),
  ('a7000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'R3', 'Narrative');

create temporary table t (k text primary key, id uuid) on commit drop;
grant select on t to service_role, authenticated, anon;

create function pg_temp.add(k text, report uuid, analyst uuid, kind public.indicator_type_enum, raw text, normalized text, rule text)
returns void language plpgsql as $$
declare v_id uuid;
begin
  v_id := (public.add_manual_indicator(report, analyst, kind, raw) ->> 'indicator_id')::uuid;
  insert into t values (k, v_id);
  if rule is not null then
    perform public.apply_indicator_normalization(v_id, raw, normalized, rule);
  end if;
end $$;

select pg_temp.add('r1url', 'a7000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'url', 'https://novatrade.com/invest', 'https://novatrade.com/invest', 'url_canonicalization_v1');
select pg_temp.add('r1lead', 'a7000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'url', 'https://www.novatrade.com/invest', 'https://www.novatrade.com/invest', 'url_canonicalization_v1');
select pg_temp.add('r1social', 'a7000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'social_media_account', 'novatrade', 'novatrade', 'social_handle_casefold_v1');
select pg_temp.add('r1phone', 'a7000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'phone_number', '+1 202 555 0147', '+12025550147', 'phone_e164_libphonenumber_v1');
select pg_temp.add('r2url', 'a7000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'url', 'https://novatrade.com/invest', 'https://novatrade.com/invest', 'url_canonicalization_v1');
select pg_temp.add('r2company', 'a7000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'company_identity', 'novatrade', 'novatrade', 'company_name_casefold_v1');
select pg_temp.add('r2phone', 'a7000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'phone_number', '+1 202 555 0148', '+12025550148', 'phone_e164_libphonenumber_v1');
select pg_temp.add('r2pending', 'a7000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'phone_number', '+1 202 555 0147', null, null);
select pg_temp.add('r3url', 'a7000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'url', 'https://www.novatrade.net/invest', 'https://www.novatrade.net/invest', 'url_canonicalization_v1');

-- ===========================================================================
-- Access control
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_error('analyst cannot call record_relationship', $q$
  select public.record_relationship((select id from t where k = 'r1url'), 'a7000000-0000-0000-0000-000000000001',
    (select id from t where k = 'r2url'), 'a7000000-0000-0000-0000-000000000002', 'exact_match', 1.0, null) $q$, '42501');
select gsin_test.expect_error('analyst cannot call reevaluate_relationship',
  $q$ select public.reevaluate_relationship(gen_random_uuid(), 'x', 'x', false, null) $q$, '42501');
select gsin_test.expect_error('analyst cannot change relationship review state directly',
  $q$ update public.relationships set review_status = 'active' $q$, '42501', 'permission denied');
select gsin_test.expect_ok('analyst-inserted report: matching outcome cannot be pre-set', $q$
  insert into public.scam_reports (id, analyst_id, title, description, matching_status, matching_error)
  values ('a7000000-0000-0000-0000-0000000000ff', '11111111-1111-1111-1111-111111111111', 'R', 'D', 'succeeded', 'x') $q$);
select gsin_test.expect_error('analyst cannot update matching status',
  $q$ update public.scam_reports set matching_status = 'succeeded' $q$, '42501', 'permission denied');
reset role;
select gsin_test.expect_value('insert reset matching_status to pending', $q$
  select matching_status || '|' || coalesce(matching_error, '<null>') from public.scam_reports where id = 'a7000000-0000-0000-0000-0000000000ff' $q$,
  'pending|<null>');
select gsin_test.expect_error('matching_status is constrained', $q$
  update public.scam_reports set matching_status = 'done' where id = 'a7000000-0000-0000-0000-000000000001' $q$, '23514');

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot call record_relationship', $q$
  select public.record_relationship(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'exact_match', 1.0, null) $q$, '42501');
reset role;

-- ===========================================================================
-- Recording
-- ===========================================================================
set local role service_role;
create function pg_temp.rec(kx text, rx uuid, ky text, ry uuid, kind public.relationship_type_enum, score float, alg text)
returns text language sql as $$
  select public.record_relationship((select id from t where k = kx), rx, (select id from t where k = ky), ry, kind, score, alg)::text
$$;

create function pg_temp.js(j text, k text) returns text language sql as $$ select j::jsonb ->> k $$;

select gsin_test.expect_value('exact match recorded (proposed in reverse order)', $q$
  select pg_temp.js(pg_temp.rec('r2url', 'a7000000-0000-0000-0000-000000000002', 'r1url', 'a7000000-0000-0000-0000-000000000001', 'exact_match', 1.0, null), 'status') $q$,
  'created');
select gsin_test.expect_value('exact match: canonical order and full provenance', $q$
  select (report_a_id = 'a7000000-0000-0000-0000-000000000001' and indicator_a_id = (select id from t where k = 'r1url')
          and report_b_id = 'a7000000-0000-0000-0000-000000000002' and indicator_b_id = (select id from t where k = 'r2url'))::text
         || '|' || relationship_type || '|' || shared_normalized_value || '|' || similarity_score || '|' || normalization_rule
         || '|' || coalesce(similarity_algorithm, '<null>') || '|' || review_status || '|' || corroboration_level
         || '|' || (discovery_timestamp is not null)::text
  from public.relationships $q$,
  'true|exact_match|https://novatrade.com/invest|1|url_canonicalization_v1|<null>|active|unverified|true');
select gsin_test.expect_value('repeat (either order) is idempotent', $q$
  select pg_temp.js(pg_temp.rec('r1url', 'a7000000-0000-0000-0000-000000000001', 'r2url', 'a7000000-0000-0000-0000-000000000002', 'exact_match', 1.0, null), 'status')
         || '|' || pg_temp.js(pg_temp.rec('r2url', 'a7000000-0000-0000-0000-000000000002', 'r1url', 'a7000000-0000-0000-0000-000000000001', 'exact_match', 1.0, null), 'status')
         || '|' || (select count(*) from public.relationships) $q$,
  'exists|exists|1');

select gsin_test.expect_value('lead recorded', $q$
  select pg_temp.js(pg_temp.rec('r3url', 'a7000000-0000-0000-0000-000000000003', 'r1url', 'a7000000-0000-0000-0000-000000000001', 'similarity_lead', 0.7, 'url_tld_subdomain_v1'), 'status') $q$,
  'created');
select gsin_test.expect_value('lead provenance: url_tld_subdomain_v1, score in (0,1), shared = report-A value', $q$
  select shared_normalized_value || '|' || similarity_score || '|' || similarity_algorithm || '|' || normalization_rule
  from public.relationships where relationship_type = 'similarity_lead' $q$,
  'https://novatrade.com/invest|0.7|url_tld_subdomain_v1|url_canonicalization_v1');

-- Rejections: nothing inserted, reason returned for logging.
create function pg_temp.reason(j text) returns text language sql as $$ select (j::jsonb ->> 'status') || ':' || (j::jsonb ->> 'reason') $$;
select gsin_test.expect_value('ownership: indicator does not belong to the proposed report', $q$
  select pg_temp.reason(pg_temp.rec('r1url', 'a7000000-0000-0000-0000-000000000003', 'r3url', 'a7000000-0000-0000-0000-000000000002', 'similarity_lead', 0.7, 'url_tld_subdomain_v1')) $q$,
  'rejected:ownership_mismatch');
select gsin_test.expect_value('ownership: unknown indicator', $q$
  select pg_temp.reason(public.record_relationship(gen_random_uuid(), 'a7000000-0000-0000-0000-000000000001',
    (select id from t where k = 'r2url'), 'a7000000-0000-0000-0000-000000000002', 'exact_match', 1.0, null)::text) $q$,
  'rejected:indicator_not_found');
select gsin_test.expect_value('same report', $q$
  select pg_temp.reason(pg_temp.rec('r1url', 'a7000000-0000-0000-0000-000000000001', 'r1lead', 'a7000000-0000-0000-0000-000000000001', 'similarity_lead', 0.8, 'url_tld_subdomain_v1')) $q$,
  'rejected:same_report');
select gsin_test.expect_value('different types', $q$
  select pg_temp.reason(pg_temp.rec('r1social', 'a7000000-0000-0000-0000-000000000001', 'r2company', 'a7000000-0000-0000-0000-000000000002', 'exact_match', 1.0, null)) $q$,
  'rejected:type_mismatch');
select gsin_test.expect_value('NULL normalized value (pending)', $q$
  select pg_temp.reason(pg_temp.rec('r1phone', 'a7000000-0000-0000-0000-000000000001', 'r2pending', 'a7000000-0000-0000-0000-000000000002', 'exact_match', 1.0, null)) $q$,
  'rejected:not_normalized');
select gsin_test.expect_value('exact with different values', $q$
  select pg_temp.reason(pg_temp.rec('r1phone', 'a7000000-0000-0000-0000-000000000001', 'r2phone', 'a7000000-0000-0000-0000-000000000002', 'exact_match', 1.0, null)) $q$,
  'rejected:value_mismatch');
select gsin_test.expect_value('lead between non-URLs', $q$
  select pg_temp.reason(pg_temp.rec('r1phone', 'a7000000-0000-0000-0000-000000000001', 'r2phone', 'a7000000-0000-0000-0000-000000000002', 'similarity_lead', 0.5, 'url_tld_subdomain_v1')) $q$,
  'rejected:lead_requires_url');
select gsin_test.expect_value('lead with identical values', $q$
  select pg_temp.reason(pg_temp.rec('r1url', 'a7000000-0000-0000-0000-000000000001', 'r2url', 'a7000000-0000-0000-0000-000000000002', 'similarity_lead', 0.5, 'url_tld_subdomain_v1')) $q$,
  'rejected:identical_values_are_exact');
select gsin_test.expect_value('lead score boundaries: 0, 1 and NULL rejected; missing algorithm rejected', $q$
  select string_agg(pg_temp.reason(pg_temp.rec('r1lead', 'a7000000-0000-0000-0000-000000000001', 'r2url', 'a7000000-0000-0000-0000-000000000002', 'similarity_lead', s, a)), ',' order by o)
  from (values (1, 0.0::float, 'url_tld_subdomain_v1'), (2, 1.0, 'url_tld_subdomain_v1'), (3, null, 'url_tld_subdomain_v1'), (4, 0.8, null)) v(o, s, a) $q$,
  'rejected:invalid_lead_metadata,rejected:invalid_lead_metadata,rejected:invalid_lead_metadata,rejected:invalid_lead_metadata');
select gsin_test.expect_value('exact must have score exactly 1.0 and no algorithm', $q$
  select pg_temp.reason(pg_temp.rec('r1social', 'a7000000-0000-0000-0000-000000000001', 'r1social', 'a7000000-0000-0000-0000-000000000001', 'exact_match', 1.0, null))
         || ',' || pg_temp.reason(pg_temp.rec('r1url', 'a7000000-0000-0000-0000-000000000001', 'r2url', 'a7000000-0000-0000-0000-000000000002', 'exact_match', 0.99, null)) $q$,
  'rejected:same_report,rejected:invalid_exact_metadata');
select gsin_test.expect_value('rejections inserted nothing', $q$ select count(*)::text from public.relationships $q$, '2');
reset role;

-- ===========================================================================
-- Re-evaluation after a correction
-- ===========================================================================
create function pg_temp.exact_id() returns uuid language sql as $$ select id from public.relationships where relationship_type = 'exact_match' $$;
create function pg_temp.reeval(va text, vb text, sim boolean, actor uuid) returns text language sql as $$
  select public.reevaluate_relationship(pg_temp.exact_id(), va, vb, sim, actor) ->> 'status'
$$;
create function pg_temp.snapshot() returns text language sql as $$
  select report_a_id::text || indicator_a_id::text || report_b_id::text || indicator_b_id::text || relationship_type || shared_normalized_value
         || similarity_score || normalization_rule || coalesce(similarity_algorithm, '') || discovery_timestamp
  from public.relationships where relationship_type = 'exact_match'
$$;
create temporary table snap on commit drop as select pg_temp.snapshot() as v;

-- Analyst 2 corrects the R2 URL: edit_indicator clears normalized_value.
select public.edit_indicator((select id from t where k = 'r2url'), '22222222-2222-2222-2222-222222222222', 'https://other-domain.example/');
set local role service_role;
select gsin_test.expect_value('stale caller values are refused (concurrent change)', $q$
  select pg_temp.reeval('https://novatrade.com/invest', 'https://novatrade.com/invest', false, null) $q$, 'changed');
select gsin_test.expect_value('NULL value after correction → needs_review', $q$
  select pg_temp.reeval('https://novatrade.com/invest', null, false, '22222222-2222-2222-2222-222222222222') $q$, 'needs_review');
select gsin_test.expect_value('re-running re-evaluation is a no-op', $q$
  select pg_temp.reeval('https://novatrade.com/invest', null, false, '22222222-2222-2222-2222-222222222222') $q$, 'unchanged');
reset role;
select gsin_test.expect_value('exactly one audit entry, attributed to the correcting analyst, with before/after', $q$
  select count(*) || '|' || min(analyst_id::text) || '|' || min(before_state ->> 'review_status') || '|' || min(after_state ->> 'review_status')
         || '|' || min(after_state ->> 'corroboration_recheck_required')
  from public.analyst_audit_log where action_type = 'relationship_needs_review' and target_id = pg_temp.exact_id() $q$,
  '1|22222222-2222-2222-2222-222222222222|active|needs_review|false');
select gsin_test.expect_value('provenance unchanged and the row kept', $q$
  select (pg_temp.snapshot() = (select v from snap))::text || '|' || (select count(*) from public.relationships) $q$, 'true|2');
select gsin_test.expect_error('provenance remains immutable', $q$
  update public.relationships set shared_normalized_value = 'https://other-domain.example/' where id = pg_temp.exact_id() $q$, 'P0001', 'immutable');

set local role service_role;
select public.apply_indicator_normalization((select id from t where k = 'r2url'), 'https://other-domain.example/', 'https://other-domain.example/', 'url_canonicalization_v1');
select gsin_test.expect_value('a different non-NULL value stays in review', $q$
  select pg_temp.reeval('https://novatrade.com/invest', 'https://other-domain.example/', false, null) $q$, 'unchanged');
reset role;

-- Corrected back to the original value: re-matching reuses (reactivates) the existing row.
select public.edit_indicator((select id from t where k = 'r2url'), '22222222-2222-2222-2222-222222222222', 'https://novatrade.com/invest');
set local role service_role;
select public.apply_indicator_normalization((select id from t where k = 'r2url'), 'https://novatrade.com/invest', 'https://novatrade.com/invest', 'url_canonicalization_v1');
select gsin_test.expect_value('re-matching a stale pair with identical provenance reactivates it', $q$
  select pg_temp.js(pg_temp.rec('r2url', 'a7000000-0000-0000-0000-000000000002', 'r1url', 'a7000000-0000-0000-0000-000000000001', 'exact_match', 1.0, null), 'status') $q$,
  'reactivated');
select gsin_test.expect_value('...reusing the same row (no duplicate); a further re-run is idempotent', $q$
  select (pg_temp.js(pg_temp.rec('r2url', 'a7000000-0000-0000-0000-000000000002', 'r1url', 'a7000000-0000-0000-0000-000000000001', 'exact_match', 1.0, null), 'relationship_id') = pg_temp.exact_id()::text)::text
         || '|' || (select review_status from public.relationships where id = pg_temp.exact_id())
         || '|' || (select count(*) from public.relationships) $q$,
  'true|active|2');
reset role;
select gsin_test.expect_value('reactivation audited (system actor)', $q$
  select count(*) || '|' || coalesce(min(analyst_id::text), '<null>') from public.analyst_audit_log
  where action_type = 'relationship_reactivated' and target_id = pg_temp.exact_id() $q$, '1|<null>');

-- Re-evaluation path to active again, and the conflict path.
select public.edit_indicator((select id from t where k = 'r2url'), '22222222-2222-2222-2222-222222222222', 'https://www.novatrade.org/invest');
set local role service_role;
select pg_temp.reeval('https://novatrade.com/invest', null, false, null);
select public.apply_indicator_normalization((select id from t where k = 'r2url'), 'https://www.novatrade.org/invest', 'https://www.novatrade.org/invest', 'url_canonicalization_v1');
select gsin_test.expect_value('matching again under different values: conflict', $q$
  select pg_temp.js(pg_temp.rec('r2url', 'a7000000-0000-0000-0000-000000000002', 'r1url', 'a7000000-0000-0000-0000-000000000001', 'similarity_lead', 0.7, 'url_tld_subdomain_v1'), 'status') $q$,
  'conflict');
select gsin_test.expect_value('...kept for review, provenance unchanged, no duplicate', $q$
  select (select review_status || '|' || relationship_type from public.relationships where id = pg_temp.exact_id())
         || '|' || (select count(*) from public.relationships) $q$,
  'needs_review|exact_match|2');
reset role;
select gsin_test.expect_value('conflict audited', $q$
  select count(*)::text from public.analyst_audit_log where action_type = 'relationship_rematch_conflict' and target_id = pg_temp.exact_id() $q$, '1');

select public.edit_indicator((select id from t where k = 'r2url'), '22222222-2222-2222-2222-222222222222', 'https://novatrade.com/invest');
set local role service_role;
select public.apply_indicator_normalization((select id from t where k = 'r2url'), 'https://novatrade.com/invest', 'https://novatrade.com/invest', 'url_canonicalization_v1');
select gsin_test.expect_value('re-evaluation reactivates when the values satisfy the recorded rule again', $q$
  select pg_temp.reeval('https://novatrade.com/invest', 'https://novatrade.com/invest', false, '22222222-2222-2222-2222-222222222222') $q$, 'reactivated');
reset role;

-- Lead re-evaluation honours the caller's algorithm verdict; corroboration re-check flag.
update public.relationships set corroboration_level = 'human-reviewed' where relationship_type = 'similarity_lead';
set local role service_role;
select gsin_test.expect_value('lead still similar → unchanged', $q$
  select public.reevaluate_relationship((select id from public.relationships where relationship_type = 'similarity_lead'),
    'https://novatrade.com/invest', 'https://www.novatrade.net/invest', true, null) ->> 'status' $q$, 'unchanged');
select gsin_test.expect_value('lead no longer similar → needs_review with corroboration re-check flagged', $q$
  select public.reevaluate_relationship((select id from public.relationships where relationship_type = 'similarity_lead'),
    'https://novatrade.com/invest', 'https://www.novatrade.net/invest', false, null) ->> 'corroboration_recheck_required' $q$,
  'true');
select gsin_test.expect_value('...corroboration level left unchanged (Task 8 rules), review state changed', $q$
  select corroboration_level::text || '|' || review_status from public.relationships where relationship_type = 'similarity_lead' $q$,
  'human-reviewed|needs_review');
reset role;

select gsin_test.expect_value('audit log entries for relationships are append-only system/analyst records', $q$
  select count(*)::text from public.analyst_audit_log where target_table = 'relationships' $q$, '6');

rollback;

-- GSIN Task 8 — database verification (single session, rolled back):
-- access control; independence from stored provenance (same analyst, duplicate content,
-- no evidence file); similarity leads, needs_review, disputed / invalidated relationships
-- and disputed supporters never count; corroborated only with an independent exact match;
-- idempotent recalculation; downgrade when support goes away; reuse after re-match;
-- Analyst review authorization, transition table and audit (Property 14).

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'analyst1@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'analyst2@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'analyst3@example.test');
insert into public.scam_reports (id, analyst_id, title, description) values
  ('a8000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'R1', 'N'),
  ('a8000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'R2', 'N'),
  ('a8000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'R3', 'N'),
  ('a8000000-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 'R4', 'N'),
  ('a8000000-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'R5', 'N');
insert into public.evidence_files (id, report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path) values
  ('f8000000-0000-0000-0000-000000000001', 'a8000000-0000-0000-0000-000000000001', 'a.txt', 'r1/a.txt', 'text/plain', 1, repeat('1', 64), 'direct_text'),
  ('f8000000-0000-0000-0000-000000000002', 'a8000000-0000-0000-0000-000000000002', 'b.txt', 'r2/b.txt', 'text/plain', 1, repeat('2', 64), 'direct_text'),
  ('f8000000-0000-0000-0000-000000000003', 'a8000000-0000-0000-0000-000000000003', 'c.txt', 'r3/c.txt', 'text/plain', 1, repeat('3', 64), 'direct_text'),
  -- R4's file is a byte-identical copy of R1's file under another name.
  ('f8000000-0000-0000-0000-000000000004', 'a8000000-0000-0000-0000-000000000004', 'copy.txt', 'r4/copy.txt', 'text/plain', 1, repeat('1', 64), 'direct_text');

create temporary table t (k text primary key, id uuid) on commit drop;
grant select on t to service_role, authenticated, anon;

create function pg_temp.add(k text, report uuid, analyst uuid, value text, file uuid) returns void language plpgsql as $$
declare v_id uuid;
begin
  v_id := (public.add_manual_indicator(report, analyst, 'url', value, file) ->> 'indicator_id')::uuid;
  insert into t values (k, v_id);
  perform public.apply_indicator_normalization(v_id, value, value, 'url_canonicalization_v1');
end $$;
create function pg_temp.i(key text) returns uuid language sql as $$ select id from t where k = key $$;
create function pg_temp.rep(key text) returns uuid language sql as $$ select report_id from public.indicators where id = pg_temp.i(key) $$;
create function pg_temp.exact(kx text, ky text) returns text language sql as $$
  select public.record_relationship(pg_temp.i(kx), pg_temp.rep(kx), pg_temp.i(ky), pg_temp.rep(ky), 'exact_match', 1.0, null) ->> 'status' $$;
create function pg_temp.recalc(key text) returns jsonb language sql as $$ select public.recalculate_indicator_corroboration(pg_temp.i(key)) $$;
create function pg_temp.level(key text) returns text language sql as $$ select corroboration_level::text from public.indicators where id = pg_temp.i(key) $$;
create function pg_temp.rel(kx text, ky text) returns uuid language sql as $$
  select id from public.relationships where indicator_a_id in (pg_temp.i(kx), pg_temp.i(ky)) and indicator_b_id in (pg_temp.i(kx), pg_temp.i(ky)) $$;
create function pg_temp.review(tbl text, target uuid, analyst uuid, decision public.corroboration_level_enum) returns text language sql as $$
  select public.review_corroboration(tbl, target, analyst, decision) ->> 'status' $$;

select pg_temp.add('i1', 'a8000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'https://novatrade.com/', 'f8000000-0000-0000-0000-000000000001');
select pg_temp.add('i2', 'a8000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'https://novatrade.com/', 'f8000000-0000-0000-0000-000000000002');
select pg_temp.add('i3', 'a8000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'https://novatrade.com/', 'f8000000-0000-0000-0000-000000000003');
select pg_temp.add('i4', 'a8000000-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 'https://novatrade.com/', 'f8000000-0000-0000-0000-000000000004');
select pg_temp.add('i5', 'a8000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'https://www.novatrade.net/', 'f8000000-0000-0000-0000-000000000002');
select pg_temp.add('i6', 'a8000000-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'https://novatrade.com/', null);

-- ===========================================================================
-- Access control
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_error('analyst cannot call recalculate_indicator_corroboration',
  $q$ select public.recalculate_indicator_corroboration(pg_temp.i('i1')) $q$, '42501');
select gsin_test.expect_error('analyst cannot call review_corroboration directly (not even for own report)',
  $q$ select public.review_corroboration('indicators', pg_temp.i('i1'), '11111111-1111-1111-1111-111111111111', 'human-reviewed') $q$, '42501');
select gsin_test.expect_error('analyst cannot set corroboration levels directly',
  $q$ update public.indicators set corroboration_level = 'human-reviewed' $q$, '42501', 'permission denied');
select gsin_test.expect_error('analyst cannot write independence records',
  $q$ insert into public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id, is_independent)
      values (pg_temp.i('i1'), pg_temp.i('i2'), true) $q$, '42501', 'permission denied');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot call recalculate_indicator_corroboration',
  $q$ select public.recalculate_indicator_corroboration(gen_random_uuid()) $q$, '42501');
reset role;

-- ===========================================================================
-- Independence from stored provenance
-- ===========================================================================
create function pg_temp.ice(kx text, ky text) returns text language sql as $$
  select coalesce(string_agg(is_independent::text || ':' || coalesce(independence_failure_reason, '-'), ','), '<none>')
  from public.indicator_corroboration_evidence where indicator_id = pg_temp.i(kx) and supporting_indicator_id = pg_temp.i(ky) $$;

set local role service_role;
select pg_temp.exact('i1', 'i3');
select gsin_test.expect_value('same analyst does not qualify (different files and hashes)', $q$
  select (pg_temp.recalc('i1') ->> 'independent_count') || '|' || pg_temp.level('i1') || '|' || pg_temp.ice('i1', 'i3') $q$,
  '0|unverified|false:same_analyst');

select pg_temp.exact('i1', 'i4');
select gsin_test.expect_value('identical content under another name does not qualify (different analysts and files)', $q$
  select (pg_temp.recalc('i1') ->> 'independent_count') || '|' || pg_temp.level('i1') || '|' || pg_temp.ice('i1', 'i4') $q$,
  '0|unverified|false:duplicate_evidence_content');

select pg_temp.exact('i1', 'i6');
select gsin_test.expect_value('supporter without an evidence file never counts and records no row; reasons explained', $q$
  select (select string_agg(e ->> 'reason', ',' order by e ->> 'reason') from jsonb_array_elements(pg_temp.recalc('i1') -> 'excluded') e)
         || '|' || pg_temp.level('i1') || '|' || pg_temp.ice('i1', 'i6') $q$,
  'duplicate_evidence_content,no_evidence_file,same_analyst|unverified|<none>');

select gsin_test.expect_value('a similarity lead from a fully independent source never corroborates', $q$
  select (public.record_relationship(pg_temp.i('i1'), pg_temp.rep('i1'), pg_temp.i('i5'), pg_temp.rep('i5'), 'similarity_lead', 0.7, 'url_tld_subdomain_v1') ->> 'status')
         || '|' || (pg_temp.recalc('i1') ->> 'independent_count') || '|' || pg_temp.level('i1') || '|' || pg_temp.ice('i1', 'i5') $q$,
  'created|0|unverified|<none>');
select gsin_test.expect_value('a similarity lead can never be corroborated (constraint)', $q$
  select pg_temp.level('i5') $q$, 'unverified');
reset role;
select gsin_test.expect_error('similarity_lead_never_corroborated still enforced',
  $q$ update public.relationships set corroboration_level = 'corroborated' where relationship_type = 'similarity_lead' $q$, '23514');

-- ===========================================================================
-- Corroboration, idempotency, downgrade and reuse
-- ===========================================================================
set local role service_role;
select pg_temp.exact('i1', 'i2');
select gsin_test.expect_value('independent exact match (analyst, file and hash all differ) → corroborated', $q$
  select (pg_temp.recalc('i1') ->> 'status') || '|' || pg_temp.level('i1') || '|' || pg_temp.ice('i1', 'i2') $q$,
  'corroborated|corroborated|true:-');
select gsin_test.expect_value('repeated recalculation is idempotent (no new rows, no new audit)', $q$
  select (pg_temp.recalc('i1') ->> 'status') || '|' || (pg_temp.recalc('i1') ->> 'status') || '|' ||
         (select count(*) from public.indicator_corroboration_evidence where indicator_id = pg_temp.i('i1')) $q$,
  'unchanged|unchanged|3');
reset role;
select gsin_test.expect_value('exactly one system audit entry for the corroboration, with supporters', $q$
  select count(*) || '|' || coalesce(min(analyst_id::text), '<null>') || '|' || min(before_state ->> 'corroboration_level') || '|'
         || min(after_state ->> 'corroboration_level') || '|' || min(after_state -> 'independent_supporters' ->> 0)
  from public.analyst_audit_log where action_type = 'indicator_corroborated' and target_id = pg_temp.i('i1') $q$,
  '1|<null>|unverified|corroborated|' || pg_temp.i('i2'));
select gsin_test.expect_error('independence records are unique per pair', $q$
  insert into public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id, is_independent)
  values (pg_temp.i('i1'), pg_temp.i('i2'), true) $q$, '23505');

-- The R2 author corrects i2: the relationship goes to needs_review and stops counting.
select public.edit_indicator(pg_temp.i('i2'), '22222222-2222-2222-2222-222222222222', 'https://elsewhere.example/');
set local role service_role;
select public.reevaluate_relationship(pg_temp.rel('i1', 'i2'), 'https://novatrade.com/', null, false, null);
select gsin_test.expect_value('needs_review relationship never counts → downgraded', $q$
  select (pg_temp.recalc('i1') ->> 'status') || '|' || pg_temp.level('i1') $q$, 'downgraded|unverified');
reset role;
select gsin_test.expect_value('downgrade audited by the system', $q$
  select count(*) || '|' || min(before_state ->> 'corroboration_level') || '|' || min(after_state ->> 'corroboration_level')
  from public.analyst_audit_log where action_type = 'indicator_corroboration_withdrawn' and target_id = pg_temp.i('i1') $q$,
  '1|corroborated|unverified');
select gsin_test.expect_value('independence record kept (append-only history)', $q$ select pg_temp.ice('i1', 'i2') $q$, 'true:-');

-- Corrected back: the stale row is reused and support counts again.
select public.edit_indicator(pg_temp.i('i2'), '22222222-2222-2222-2222-222222222222', 'https://novatrade.com/');
set local role service_role;
select public.apply_indicator_normalization(pg_temp.i('i2'), 'https://novatrade.com/', 'https://novatrade.com/', 'url_canonicalization_v1');
select gsin_test.expect_value('re-matched (reactivated) relationship supports corroboration again', $q$
  select pg_temp.exact('i1', 'i2') || '|' || (pg_temp.recalc('i1') ->> 'status') $q$, 'reactivated|corroborated');

-- ===========================================================================
-- Analyst review
-- ===========================================================================
select gsin_test.expect_error('a non-author cannot review a relationship', $q$
  select pg_temp.review('relationships', pg_temp.rel('i1', 'i2'), '33333333-3333-3333-3333-333333333333', 'disputed') $q$,
  '42501', 'review_forbidden');
select gsin_test.expect_error('corroborated cannot be set by review', $q$
  select pg_temp.review('relationships', pg_temp.rel('i1', 'i2'), '22222222-2222-2222-2222-222222222222', 'corroborated') $q$, '22023');
select gsin_test.expect_value('the author of either report may dispute the relationship', $q$
  select pg_temp.review('relationships', pg_temp.rel('i1', 'i2'), '22222222-2222-2222-2222-222222222222', 'disputed') $q$, 'updated');
select gsin_test.expect_value('disputed relationship never counts → downgraded', $q$
  select (pg_temp.recalc('i1') ->> 'status') || '|' || pg_temp.level('i1') $q$, 'downgraded|unverified');
select gsin_test.expect_value('disputed cannot be reversed to human-reviewed', $q$
  select pg_temp.review('relationships', pg_temp.rel('i1', 'i2'), '11111111-1111-1111-1111-111111111111', 'human-reviewed') $q$, 'not_allowed');
select gsin_test.expect_value('disputed → invalidated is allowed; repeating it is a no-op', $q$
  select pg_temp.review('relationships', pg_temp.rel('i1', 'i2'), '11111111-1111-1111-1111-111111111111', 'invalidated')
         || '|' || pg_temp.review('relationships', pg_temp.rel('i1', 'i2'), '11111111-1111-1111-1111-111111111111', 'invalidated') $q$,
  'updated|unchanged');
select gsin_test.expect_value('invalidated relationship never counts', $q$
  select (pg_temp.recalc('i1') ->> 'independent_count') || '|' || pg_temp.level('i1') $q$, '0|unverified');

select gsin_test.expect_error('only the report author may confirm an indicator', $q$
  select pg_temp.review('indicators', pg_temp.i('i1'), '22222222-2222-2222-2222-222222222222', 'human-reviewed') $q$, '42501');
select gsin_test.expect_value('explicit confirmation → human-reviewed', $q$
  select pg_temp.review('indicators', pg_temp.i('i1'), '11111111-1111-1111-1111-111111111111', 'human-reviewed') $q$, 'updated');
select gsin_test.expect_value('automated recalculation never changes human-reviewed', $q$
  select (pg_temp.recalc('i1') ->> 'status') || '|' || pg_temp.level('i1') $q$, 'unchanged|human-reviewed');
-- i1 ↔ i6: the R5 author corrects i6, so the relationship goes to needs_review.
select public.edit_indicator(pg_temp.i('i6'), '22222222-2222-2222-2222-222222222222', 'https://elsewhere.example/');
select public.reevaluate_relationship(pg_temp.rel('i1', 'i6'), 'https://novatrade.com/', null, false, null);
select gsin_test.expect_value('a needs_review relationship cannot be confirmed, but can be disputed', $q$
  select pg_temp.review('relationships', pg_temp.rel('i1', 'i6'), '22222222-2222-2222-2222-222222222222', 'human-reviewed')
         || '|' || pg_temp.review('relationships', pg_temp.rel('i1', 'i6'), '22222222-2222-2222-2222-222222222222', 'disputed') $q$,
  'not_allowed|updated');

-- Disputed supporter: i3 (A1) ↔ i2 (A2) is independent, until i2 is disputed.
select pg_temp.exact('i3', 'i2');
select gsin_test.expect_value('i3 corroborated by independent i2', $q$ select pg_temp.recalc('i3') ->> 'status' $q$, 'corroborated');
select gsin_test.expect_value('the R2 author disputes i2', $q$
  select pg_temp.review('indicators', pg_temp.i('i2'), '22222222-2222-2222-2222-222222222222', 'disputed') $q$, 'updated');
select gsin_test.expect_value('a disputed supporting indicator never counts → downgraded', $q$
  select (pg_temp.recalc('i3') ->> 'status') || '|' || pg_temp.level('i3') $q$, 'downgraded|unverified');
reset role;

select gsin_test.expect_value('review audit: analyst, timestamp, before/after', $q$
  select string_agg(action_type || ':' || analyst_id || ':' || (before_state ->> 'corroboration_level') || '>' || (after_state ->> 'corroboration_level')
                    || ':' || ((after_state ->> 'reviewed_at') is not null)::text, ',' order by performed_at, action_type)
  from public.analyst_audit_log where action_type ~ '^(confirm|dispute|invalidate)_' $q$,
  'confirm_indicator:11111111-1111-1111-1111-111111111111:unverified>human-reviewed:true,'
  || 'dispute_indicator:22222222-2222-2222-2222-222222222222:unverified>disputed:true,'
  || 'dispute_relationship:22222222-2222-2222-2222-222222222222:unverified>disputed:true,'
  || 'dispute_relationship:22222222-2222-2222-2222-222222222222:unverified>disputed:true,'
  || 'invalidate_relationship:11111111-1111-1111-1111-111111111111:disputed>invalidated:true');
select gsin_test.expect_value('Property 14: every human-reviewed row has a confirming audit entry with analyst and time', $q$
  select count(*)::text from (
    select id, 'indicators' t from public.indicators where corroboration_level = 'human-reviewed'
    union all select id, 'relationships' from public.relationships where corroboration_level = 'human-reviewed') h
  where not exists (select 1 from public.analyst_audit_log a
                    where a.target_id = h.id and a.target_table = h.t and a.action_type like 'confirm_%'
                      and a.analyst_id is not null and a.performed_at is not null) $q$, '0');
select gsin_test.expect_value('Property 7: every corroborated indicator has an independent, eligible exact-match supporter', $q$
  select count(*)::text from public.indicators x where x.corroboration_level = 'corroborated' and not exists (
    select 1 from public.indicator_corroboration_evidence c
      join public.relationships r on r.relationship_type = 'exact_match' and r.review_status = 'active'
       and r.corroboration_level not in ('disputed', 'invalidated')
       and ((r.indicator_a_id = x.id and r.indicator_b_id = c.supporting_indicator_id)
         or (r.indicator_b_id = x.id and r.indicator_a_id = c.supporting_indicator_id))
     where c.indicator_id = x.id and c.is_independent) $q$, '0');
select gsin_test.expect_error('provenance and original values untouched by corroboration (guard still active)',
  $q$ update public.indicators set evidence_file_id = null where id = pg_temp.i('i1') $q$, 'P0001');

rollback;

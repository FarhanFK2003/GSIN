-- GSIN Task 14 — investigation report persistence (single session, rolled back):
-- record_investigation_report access control; every rejection reason inserts nothing;
-- success writes the report, its sources and an audit entry; duplicate handling; the
-- selection rule (needs_review / invalidated links do not count, leads do); the mandatory
-- disclaimer; RLS reads.

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('14000000-0000-4000-8000-0000000000a1', 'inv1@example.test'),
  ('14000000-0000-4000-8000-0000000000a2', 'inv2@example.test'),
  ('14000000-0000-4000-8000-0000000000a3', 'inv3@example.test');
insert into public.scam_reports (id, analyst_id, title, description) values
  ('14000000-1000-4000-8000-000000000001', '14000000-0000-4000-8000-0000000000a1', 'R1', 'N'),
  ('14000000-1000-4000-8000-000000000002', '14000000-0000-4000-8000-0000000000a2', 'R2', 'N'),
  ('14000000-1000-4000-8000-000000000003', '14000000-0000-4000-8000-0000000000a1', 'R3', 'N'),
  ('14000000-1000-4000-8000-000000000004', '14000000-0000-4000-8000-0000000000a2', 'R4', 'N');

create temporary table k (name text primary key, id uuid) on commit drop;
grant select on k to service_role, authenticated;
create function pg_temp.k(n text) returns uuid language sql as $$ select id from k where name = n $$;
create function pg_temp.add(n text, report text, analyst uuid, value text) returns void language plpgsql as $$
declare v uuid;
begin
  v := (public.add_manual_indicator(pg_temp.k(report), analyst, 'url', value) ->> 'indicator_id')::uuid;
  insert into k values (n, v);
  perform public.apply_indicator_normalization(v, value, value, 'url_canonicalization_v1');
end $$;
insert into k values ('R1', '14000000-1000-4000-8000-000000000001'), ('R2', '14000000-1000-4000-8000-000000000002'),
                     ('R3', '14000000-1000-4000-8000-000000000003'), ('R4', '14000000-1000-4000-8000-000000000004'),
                     ('U1', '14000000-0000-4000-8000-0000000000a1'), ('U2', '14000000-0000-4000-8000-0000000000a2');
select pg_temp.add('I1', 'R1', pg_temp.k('U1'), 'https://novatrade.com/');
select pg_temp.add('I2', 'R2', pg_temp.k('U2'), 'https://novatrade.com/');
select pg_temp.add('I3', 'R3', pg_temp.k('U1'), 'https://novatrade.net/');
select pg_temp.add('I4', 'R4', pg_temp.k('U2'), 'https://novatrade.com/');
select pg_temp.add('X1', 'R1', pg_temp.k('U1'), 'https://unrelated.example/'); -- belongs to R1, not shared
select public.record_relationship(pg_temp.k('I1'), pg_temp.k('R1'), pg_temp.k('I2'), pg_temp.k('R2'), 'exact_match', 1.0, null);
select public.record_relationship(pg_temp.k('I1'), pg_temp.k('R1'), pg_temp.k('I3'), pg_temp.k('R3'), 'similarity_lead', 0.9, 'url_tld_subdomain_v1');
select public.record_relationship(pg_temp.k('I1'), pg_temp.k('R1'), pg_temp.k('I4'), pg_temp.k('R4'), 'exact_match', 1.0, null);
-- R1~R4 is no longer valid intelligence:
update public.relationships set review_status = 'needs_review' where indicator_b_id = pg_temp.k('I4') or indicator_a_id = pg_temp.k('I4');

-- record(analyst, reports, summary, cited reports, cited indicators)
create function pg_temp.rec(analyst uuid, reports uuid[], summary text, cr uuid[], ci uuid[], disclaimer text default 'Leads, not legal determinations.')
returns jsonb language sql as $$
  select public.record_investigation_report(analyst, reports, 'Investigation', summary, cr, ci, disclaimer, 'summary-model-x') $$;
create function pg_temp.m(kind text, n text) returns text language sql as $$ select '[[' || kind || ':' || pg_temp.k(n) || ']]' $$;
create function pg_temp.good() returns text language sql as $$
  select pg_temp.m('report', 'R1') || ' and ' || pg_temp.m('report', 'R2') || ' share ' || pg_temp.m('indicator', 'I1') || ' / ' || pg_temp.m('indicator', 'I2') || '.' $$;
create function pg_temp.reason(j jsonb) returns text language sql as $$ select (j ->> 'status') || ':' || coalesce(j ->> 'reason', '') $$;

-- ===========================================================================
-- Access control
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
select gsin_test.expect_error('analyst cannot call record_investigation_report', $q$
  select public.record_investigation_report(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], 't', 's', '{}', '{}', 'd', 'm') $q$, '42501');
select gsin_test.expect_error('analyst cannot insert investigation reports directly', $q$
  insert into public.investigation_reports (created_by_analyst_id, title, summary_text, disclaimer) values (pg_temp.k('U1'), 't', 's', 'd') $q$,
  '42501', 'permission denied');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot call record_investigation_report', $q$
  select public.record_investigation_report(gen_random_uuid(), '{}', 't', 's', '{}', '{}', 'd', 'm') $q$, '42501');
reset role;

-- ===========================================================================
-- Rejections (nothing inserted)
-- ===========================================================================
set local role service_role;
select gsin_test.expect_value('selection of one report', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1')], pg_temp.good(), array[pg_temp.k('R1')], array[pg_temp.k('I1')])) $q$, 'rejected:selection_size');
select gsin_test.expect_value('selection of eleven reports', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), (select array_agg(gen_random_uuid()) from generate_series(1, 11)), pg_temp.good(), '{}', '{}')) $q$, 'rejected:selection_size');
select gsin_test.expect_value('unknown analyst', $q$
  select pg_temp.reason(pg_temp.rec(gen_random_uuid(), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good(), array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1'), pg_temp.k('I2')])) $q$,
  'rejected:unknown_analyst');
select gsin_test.expect_value('blank summary', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], '  ', '{}', '{}')) $q$, 'rejected:invalid_text');
select gsin_test.expect_value('unknown report', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), gen_random_uuid()], pg_temp.good(), '{}', '{}')) $q$, 'rejected:unknown_report');
select gsin_test.expect_value('a report linked only by a needs_review relationship', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2'), pg_temp.k('R4')],
    pg_temp.good() || pg_temp.m('report', 'R4'), array[pg_temp.k('R1'), pg_temp.k('R2'), pg_temp.k('R4')], array[pg_temp.k('I1'), pg_temp.k('I2')])) $q$,
  'rejected:unlinked_report');
select gsin_test.expect_value('cited lists that do not match the markers in the text', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good(), array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1')])) $q$,
  'rejected:citation_mismatch');
select gsin_test.expect_value('no citations', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], 'A summary without markers.', '{}', '{}')) $q$, 'rejected:no_citations');
select gsin_test.expect_value('a requested report uncited', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.m('report', 'R1') || pg_temp.m('indicator', 'I1'),
    array[pg_temp.k('R1')], array[pg_temp.k('I1')])) $q$, 'rejected:report_uncited');
select gsin_test.expect_value('a cited report outside the selection', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good() || pg_temp.m('report', 'R3'),
    array[pg_temp.k('R1'), pg_temp.k('R2'), pg_temp.k('R3')], array[pg_temp.k('I1'), pg_temp.k('I2')])) $q$, 'rejected:unknown_citation');
select gsin_test.expect_value('a cited indicator outside the selection', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good() || pg_temp.m('indicator', 'I4'),
    array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1'), pg_temp.k('I2'), pg_temp.k('I4')])) $q$, 'rejected:unknown_citation');
select gsin_test.expect_value('no shared indicator cited (only a non-shared one)', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.m('report', 'R1') || pg_temp.m('report', 'R2') || pg_temp.m('indicator', 'X1'),
    array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('X1')])) $q$, 'rejected:no_shared_indicator');
reset role;
select gsin_test.expect_value('rejections persisted nothing', $q$
  select (select count(*) from public.investigation_reports) || '/' || (select count(*) from public.investigation_report_sources)
         || '/' || (select count(*) from public.analyst_audit_log where action_type = 'generate_investigation_report') $q$, '0/0/0');

-- ===========================================================================
-- Success, provenance, duplicates
-- ===========================================================================
set local role service_role;
create temporary table created on commit drop as
  select pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R2'), pg_temp.k('R1')], upper(pg_temp.good()), array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1'), pg_temp.k('I2')]) j;
reset role;
select gsin_test.expect_value('valid report created (upper-case markers accepted)', $q$ select j ->> 'status' from created $q$, 'created');
select gsin_test.expect_value('report row: owner, cited ids, disclaimer', $q$
  select (r.created_by_analyst_id = pg_temp.k('U1'))::text || '|' || jsonb_array_length(r.cited_report_ids) || '|' || jsonb_array_length(r.cited_indicator_ids) || '|' || r.disclaimer
  from public.investigation_reports r where r.id = (select (j ->> 'investigation_report_id')::uuid from created) $q$,
  'true|2|2|Leads, not legal determinations.');
select gsin_test.expect_value('source rows for exactly the selected reports', $q$
  select count(*)::text from public.investigation_report_sources s
  where s.investigation_report_id = (select (j ->> 'investigation_report_id')::uuid from created) and s.scam_report_id in (pg_temp.k('R1'), pg_temp.k('R2')) $q$, '2');
select gsin_test.expect_value('audit entry with the Analyst, sources and summary model', $q$
  select (analyst_id = pg_temp.k('U1'))::text || '|' || jsonb_array_length(after_state -> 'source_report_ids') || '|' || (after_state ->> 'summary_model')
  from public.analyst_audit_log where action_type = 'generate_investigation_report' $q$, 'true|2|summary-model-x');

set local role service_role;
select gsin_test.expect_value('same Analyst, same selection (any order) within two minutes → the existing report', $q$
  select (j ->> 'status') || ':' || ((j ->> 'investigation_report_id') = (select j2 ->> 'investigation_report_id' from (select j as j2 from created) c))::text
  from (select pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good(), array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1'), pg_temp.k('I2')]) j) x $q$,
  'duplicate:true');
select gsin_test.expect_value('another Analyst may generate the same selection', $q$
  select pg_temp.rec(pg_temp.k('U2'), array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good(), array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1'), pg_temp.k('I2')]) ->> 'status' $q$,
  'created');
select gsin_test.expect_value('a similarity lead links reports for selection (R3 joins through the lead)', $q$
  select pg_temp.rec(pg_temp.k('U1'), array[pg_temp.k('R1'), pg_temp.k('R2'), pg_temp.k('R3')], pg_temp.good() || pg_temp.m('report', 'R3') || pg_temp.m('indicator', 'I3'),
    array[pg_temp.k('R1'), pg_temp.k('R2'), pg_temp.k('R3')], array[pg_temp.k('I1'), pg_temp.k('I2'), pg_temp.k('I3')]) ->> 'status' $q$, 'created');
reset role;
update public.relationships set corroboration_level = 'invalidated' where relationship_type = 'similarity_lead';
set local role service_role;
select gsin_test.expect_value('an invalidated relationship no longer links reports', $q$
  select pg_temp.reason(pg_temp.rec(pg_temp.k('U2'), array[pg_temp.k('R1'), pg_temp.k('R3')], pg_temp.m('report', 'R1') || pg_temp.m('report', 'R3') || pg_temp.m('indicator', 'I1'),
    array[pg_temp.k('R1'), pg_temp.k('R3')], array[pg_temp.k('I1')])) $q$, 'rejected:unlinked_report');
select gsin_test.expect_error('the disclaimer is mandatory (CHECK; an Analyst without a recent identical report)', $q$
  select pg_temp.rec('14000000-0000-4000-8000-0000000000a3', array[pg_temp.k('R1'), pg_temp.k('R2')], pg_temp.good() || ' again', array[pg_temp.k('R1'), pg_temp.k('R2')], array[pg_temp.k('I1'), pg_temp.k('I2')], ' ') $q$,
  '23514');
reset role;
select gsin_test.expect_value('three reports in total', $q$ select count(*)::text from public.investigation_reports $q$, '3');

-- ===========================================================================
-- Reads: every Analyst (shared intelligence), never anon
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-0000000000a3","role":"authenticated"}', true);
select gsin_test.expect_value('an uninvolved Analyst can read reports and their sources', $q$
  select (select count(*) from public.investigation_reports) || '/' || (select count(*) from public.investigation_report_sources) $q$, '3/7');
select gsin_test.expect_error('Analysts cannot alter a stored report', $q$ update public.investigation_reports set title = 'x' $q$, '42501', 'permission denied');
select gsin_test.expect_error('Analysts cannot delete a stored report', $q$ delete from public.investigation_report_sources $q$, '42501', 'permission denied');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot read investigation reports', $q$ select count(*) from public.investigation_reports $q$, '42501', 'permission denied');
reset role;

rollback;

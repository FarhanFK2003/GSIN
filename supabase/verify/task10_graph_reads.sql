-- GSIN Task 10 — Investigation Graph reads (single session, rolled back).
-- The graph is built from four listings read with the signed-in Analyst's RLS client
-- (lib/graph/graphData.ts, GRAPH_COLUMNS). This proves those exact column lists are
-- readable by an authenticated Analyst under RLS — including other Analysts' reports
-- (shared intelligence) — and not by anon. The column lists below must stay identical to
-- GRAPH_COLUMNS (lib/graph/graphData.test.ts checks that).

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('a1000000-0000-0000-0000-0000000000a1', 'graph1@example.test'),
  ('a2000000-0000-0000-0000-0000000000a2', 'graph2@example.test');
insert into public.scam_reports (id, analyst_id, title, description) values
  ('a1000000-1000-0000-0000-000000000001', 'a1000000-0000-0000-0000-0000000000a1', 'G1', 'N'),
  ('a1000000-1000-0000-0000-000000000002', 'a2000000-0000-0000-0000-0000000000a2', 'G2', 'N');
insert into public.evidence_files (id, report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path) values
  ('a1000000-2000-0000-0000-000000000001', 'a1000000-1000-0000-0000-000000000002', 'g.txt', 'g2/g.txt', 'text/plain', 1, repeat('9', 64), 'direct_text');
select public.add_manual_indicator('a1000000-1000-0000-0000-000000000001', 'a1000000-0000-0000-0000-0000000000a1', 'url', 'https://g.example/');
select public.add_manual_indicator('a1000000-1000-0000-0000-000000000002', 'a2000000-0000-0000-0000-0000000000a2', 'url', 'https://g.example/', 'a1000000-2000-0000-0000-000000000001');
select public.apply_indicator_normalization(id, raw_value, raw_value, 'url_canonicalization_v1') from public.indicators
 where report_id in ('a1000000-1000-0000-0000-000000000001', 'a1000000-1000-0000-0000-000000000002');
select public.record_relationship(a.id, a.report_id, b.id, b.report_id, 'exact_match', 1.0, null)
  from public.indicators a, public.indicators b
 where a.report_id = 'a1000000-1000-0000-0000-000000000001' and b.report_id = 'a1000000-1000-0000-0000-000000000002';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select gsin_test.expect_value('graph reports listing (both Analysts'' reports)', $q$
  select count(*)::text from (select id, title, created_at, analyst_id, extraction_status, matching_status
    from public.scam_reports where id::text like 'a1000000-1000-%') s $q$, '2');
select gsin_test.expect_value('graph evidence metadata listing (another Analyst''s file)', $q$
  select count(*)::text from (select id, report_id, file_name, mime_type, size_bytes
    from public.evidence_files where id = 'a1000000-2000-0000-0000-000000000001') s $q$, '1');
select gsin_test.expect_value('graph indicators listing', $q$
  select count(*)::text from (select id, report_id, indicator_type, raw_value, normalized_value, normalization_rule, extraction_method, extraction_model_id, extraction_timestamp, review_status, corroboration_level, confidence_score, evidence_file_id
    from public.indicators where report_id::text like 'a1000000-1000-%') s $q$, '2');
select gsin_test.expect_value('graph relationships listing', $q$
  select count(*)::text from (select id, report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type, shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm, discovery_timestamp, review_status, corroboration_level
    from public.relationships where report_a_id::text like 'a1000000-1000-%') s $q$, '1');
select gsin_test.expect_error('graph reads cannot write (relationships)',
  $q$ update public.relationships set review_status = 'active' $q$, '42501', 'permission denied');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot read graph reports', $q$ select id from public.scam_reports $q$, '42501', 'permission denied');
select gsin_test.expect_error('anon cannot read graph relationships', $q$ select id from public.relationships $q$, '42501', 'permission denied');
select gsin_test.expect_error('anon cannot read graph evidence metadata', $q$ select id from public.evidence_files $q$, '42501', 'permission denied');
reset role;

rollback;

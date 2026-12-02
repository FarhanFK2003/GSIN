-- GSIN Task 9 — backend chain checkpoint (single session, rolled back).
--
-- One scenario through every backend stage, in the order the server code issues these
-- calls (Server Actions run getUser() + ownership first, then the service-role client):
--   submission (RLS insert as the Analyst) → evidence reserve / claim / finalize →
--   report-form manual indicators + AI indicators (idempotent) → normalization →
--   exact match + URL similarity lead → corroboration → correction → re-evaluation,
--   downgrade, re-match, re-corroboration → human review → audit, provenance, RLS.
-- Normalized values and the lead score are the outputs of the TypeScript normalizer and
-- url_tld_subdomain_v1 for these inputs; lib/checkpoint/backendChain.test.ts asserts that.

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('91111111-1111-1111-1111-111111111111', 'chain1@example.test'),
  ('92222222-2222-2222-2222-222222222222', 'chain2@example.test');

create function pg_temp.as_analyst(uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true)
$$;
create temporary table k (name text primary key, id uuid, extra text) on commit drop;
grant select on k to authenticated, service_role, anon;
grant insert on k to service_role;
create function pg_temp.k(n text) returns uuid language sql as $$ select id from k where name = n $$;
create function pg_temp.ind(report text, raw text) returns uuid language sql as $$
  select id from public.indicators where report_id = pg_temp.k(report) and raw_value = raw $$;

-- ===========================================================================
-- 1. Authentication and ownership: Analysts submit their own reports via RLS
-- ===========================================================================
set local role authenticated;
select pg_temp.as_analyst('91111111-1111-1111-1111-111111111111');
select gsin_test.expect_ok('analyst 1 submits report R1 (with a manual phone) under RLS', $q$
  insert into public.scam_reports (id, analyst_id, title, description, manual_phones)
  values ('c9000000-0000-0000-0000-000000000001', '91111111-1111-1111-1111-111111111111',
          'Investment scam', 'NovaTrade Capital promised 30% weekly returns.', array['+1 202 555 0147']) $q$);
select gsin_test.expect_error('analyst 1 cannot submit a report as analyst 2', $q$
  insert into public.scam_reports (analyst_id, title, description)
  values ('92222222-2222-2222-2222-222222222222', 'Forged', 'Forged') $q$, '42501');
select pg_temp.as_analyst('92222222-2222-2222-2222-222222222222');
select gsin_test.expect_ok('analyst 2 submits report R2', $q$
  insert into public.scam_reports (id, analyst_id, title, description, manual_phones)
  values ('c9000000-0000-0000-0000-000000000002', '92222222-2222-2222-2222-222222222222',
          'Crypto platform', 'Same NovaTrade team, different site.', array['+1 (202) 555-0147']) $q$);
reset role;
insert into k values ('R1', 'c9000000-0000-0000-0000-000000000001', null), ('R2', 'c9000000-0000-0000-0000-000000000002', null);
select gsin_test.expect_value('new reports start pending for extraction and matching', $q$
  select string_agg(extraction_status || '/' || matching_status, ',' order by id) from public.scam_reports
  where id in (pg_temp.k('R1'), pg_temp.k('R2')) $q$, 'pending/pending,pending/pending');

-- ===========================================================================
-- 2. Evidence: reserve → claim → finalize (server-computed SHA-256), owner only
-- ===========================================================================
set local role service_role;
select gsin_test.expect_error('analyst 2 cannot add evidence to R1', $q$
  select public.reserve_evidence_upload(pg_temp.k('R1'), '92222222-2222-2222-2222-222222222222', 'x.txt', 'text/plain', 10) $q$,
  '42501', 'evidence_upload_forbidden');
create function pg_temp.upload(report text, analyst uuid, name text, hash text) returns uuid language plpgsql as $$
declare v_res jsonb; v_claim jsonb; v_fin jsonb;
begin
  v_res := public.reserve_evidence_upload(pg_temp.k(report), analyst, name, 'text/plain', 120);
  v_claim := public.claim_evidence_upload((v_res ->> 'reservation_id')::uuid, analyst);
  v_fin := public.finalize_evidence_upload((v_res ->> 'reservation_id')::uuid, (v_claim ->> 'lease_id')::uuid, hash, 120, 'text/plain');
  return (v_fin ->> 'evidence_file_id')::uuid;
end $$;
insert into k select 'E1', pg_temp.upload('R1', '91111111-1111-1111-1111-111111111111', 'chat-r1.txt', repeat('a', 64)), null;
insert into k select 'E2', pg_temp.upload('R2', '92222222-2222-2222-2222-222222222222', 'chat-r2.txt', repeat('b', 64)), null;
select gsin_test.expect_value('evidence finalized with provenance, one file per report', $q$
  select string_agg(e.file_name || ':' || (e.content_hash ~ '^[a-f0-9]{64}$') || ':' || e.extraction_path, ',' order by e.file_name)
  from public.evidence_files e where e.report_id in (pg_temp.k('R1'), pg_temp.k('R2')) $q$,
  'chat-r1.txt:true:direct_text,chat-r2.txt:true:direct_text');

-- ===========================================================================
-- 3. Indicator extraction: report-form values + AI rows (idempotent retry)
-- ===========================================================================
select public.record_report_manual_indicators(pg_temp.k('R1'));
select public.record_report_manual_indicators(pg_temp.k('R2'));
create function pg_temp.ai(report text, ev text, rows jsonb) returns integer language sql as $$
  select public.record_ai_indicators(pg_temp.k(report), 'chain-test-model',
    (select jsonb_agg(r || jsonb_build_object('evidence_file_id', pg_temp.k(ev))) from jsonb_array_elements(rows) r)) $$;
select gsin_test.expect_value('AI indicators recorded for both reports', $q$
  select pg_temp.ai('R1', 'E1', '[{"type":"url","value":"HTTPS://NovaTrade-Capital.com/invest?utm_source=tg","confidence":0.92}]')
         + pg_temp.ai('R2', 'E2', '[{"type":"url","value":"https://novatrade-capital.com/invest","confidence":0.95},
                                   {"type":"url","value":"https://www.novatrade-capital.net/invest","confidence":0.4}]') $q$, '3');
select gsin_test.expect_value('retrying extraction records nothing twice', $q$
  select pg_temp.ai('R1', 'E1', '[{"type":"url","value":"HTTPS://NovaTrade-Capital.com/invest?utm_source=tg","confidence":0.92}]')
         + public.record_report_manual_indicators(pg_temp.k('R1')) $q$, '0');
update public.scam_reports set extraction_status = 'succeeded', extraction_updated_at = now() where id in (pg_temp.k('R1'), pg_temp.k('R2'));
select gsin_test.expect_value('provenance: method, original value, pending normalization; low confidence flagged', $q$
  select string_agg(extraction_method || ':' || (original_extraction_value = raw_value) || ':' || normalization_rule || ':' || review_status
                    || ':' || coalesce(evidence_file_id::text = pg_temp.k('E2')::text, false), ',' order by raw_value)
  from public.indicators where report_id = pg_temp.k('R2') $q$,
  'manual_entry:true:pending_normalization:pending:false,chain-test-model:true:pending_normalization:pending:true,chain-test-model:true:pending_normalization:flagged:true');

-- ===========================================================================
-- 4. Normalization (values produced by lib/normalization/normalizeIndicator.ts)
-- ===========================================================================
create function pg_temp.norm(report text, raw text, value text, rule text) returns text language sql as $$
  select public.apply_indicator_normalization(pg_temp.ind(report, raw), raw, value, rule) ->> 'status' $$;
select gsin_test.expect_value('all five indicators normalized', $q$
  select string_agg(s, ',') from (values
    (pg_temp.norm('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1')),
    (pg_temp.norm('R1', '+1 202 555 0147', '+12025550147', 'phone_e164_libphonenumber_v1')),
    (pg_temp.norm('R2', 'https://novatrade-capital.com/invest', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1')),
    (pg_temp.norm('R2', 'https://www.novatrade-capital.net/invest', 'https://www.novatrade-capital.net/invest', 'url_canonicalization_v1')),
    (pg_temp.norm('R2', '+1 (202) 555-0147', '+12025550147', 'phone_e164_libphonenumber_v1'))) v(s) $q$,
  'normalized,normalized,normalized,normalized,normalized');
select gsin_test.expect_value('raw and original values kept; low-confidence flag kept', $q$
  select raw_value || '|' || original_extraction_value || '|' || normalized_value || '|' || review_status
  from public.indicators where id = pg_temp.ind('R2', 'https://www.novatrade-capital.net/invest') $q$,
  'https://www.novatrade-capital.net/invest|https://www.novatrade-capital.net/invest|https://www.novatrade-capital.net/invest|flagged');

-- ===========================================================================
-- 5. Matching: exact URL + exact phone + URL similarity lead
-- ===========================================================================
create function pg_temp.rec(r1 text, raw1 text, r2 text, raw2 text, kind public.relationship_type_enum, score float, alg text)
returns text language sql as $$
  select public.record_relationship(pg_temp.ind(r1, raw1), pg_temp.k(r1), pg_temp.ind(r2, raw2), pg_temp.k(r2), kind, score, alg) ->> 'status' $$;
select gsin_test.expect_value('exact URL, exact phone and a URL lead recorded', $q$
  select pg_temp.rec('R2', 'https://novatrade-capital.com/invest', 'R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg', 'exact_match', 1.0, null)
         || ',' || pg_temp.rec('R2', '+1 (202) 555-0147', 'R1', '+1 202 555 0147', 'exact_match', 1.0, null)
         || ',' || pg_temp.rec('R2', 'https://www.novatrade-capital.net/invest', 'R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg', 'similarity_lead', 0.7, 'url_tld_subdomain_v1') $q$,
  'created,created,created');
select gsin_test.expect_value('re-running matching creates nothing new', $q$
  select pg_temp.rec('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg', 'R2', 'https://novatrade-capital.com/invest', 'exact_match', 1.0, null) $q$, 'exists');
update public.scam_reports set matching_status = 'succeeded', matching_updated_at = now() where id in (pg_temp.k('R1'), pg_temp.k('R2'));
select gsin_test.expect_value('relationships: canonical order, provenance, no self-relationships', $q$
  select string_agg(relationship_type || ':' || similarity_score || ':' || coalesce(similarity_algorithm, normalization_rule) || ':'
                    || (report_a_id = pg_temp.k('R1') and report_b_id = pg_temp.k('R2')), ',' order by relationship_type, similarity_score, shared_normalized_value)
  from public.relationships where report_a_id = pg_temp.k('R1') or report_b_id = pg_temp.k('R1') $q$,
  'exact_match:1:phone_e164_libphonenumber_v1:true,exact_match:1:url_canonicalization_v1:true,similarity_lead:0.7:url_tld_subdomain_v1:true');

-- ===========================================================================
-- 6. Corroboration
-- ===========================================================================
create function pg_temp.recalc(report text, raw text) returns text language sql as $$
  select public.recalculate_indicator_corroboration(pg_temp.ind(report, raw)) ->> 'status' $$;
create function pg_temp.level(report text, raw text) returns text language sql as $$
  select corroboration_level::text from public.indicators where id = pg_temp.ind(report, raw) $$;
select gsin_test.expect_value('URL: independent analysts, files and hashes → corroborated (both sides)', $q$
  select pg_temp.recalc('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg') || ',' || pg_temp.recalc('R2', 'https://novatrade-capital.com/invest') $q$,
  'corroborated,corroborated');
select gsin_test.expect_value('phone exact match without evidence files never corroborates; lead never corroborates', $q$
  select pg_temp.recalc('R1', '+1 202 555 0147') || ',' || pg_temp.recalc('R2', 'https://www.novatrade-capital.net/invest')
         || ',' || pg_temp.level('R1', '+1 202 555 0147') || ',' || pg_temp.level('R2', 'https://www.novatrade-capital.net/invest') $q$,
  'unchanged,unchanged,unverified,unverified');

-- ===========================================================================
-- 7. Correction → re-evaluation → downgrade → re-match → re-corroboration
-- ===========================================================================
reset role;
select gsin_test.expect_error('analyst 1 cannot correct analyst 2''s indicator', $q$
  select public.edit_indicator(pg_temp.ind('R2', 'https://novatrade-capital.com/invest'), '91111111-1111-1111-1111-111111111111', 'https://x.example/') $q$,
  '42501', 'indicator_forbidden');
insert into k select 'X2', pg_temp.ind('R2', 'https://novatrade-capital.com/invest'), null;
set local role service_role;
select public.edit_indicator(pg_temp.k('X2'), '92222222-2222-2222-2222-222222222222', 'https://elsewhere.example/');
select public.apply_indicator_normalization(pg_temp.k('X2'), 'https://elsewhere.example/', 'https://elsewhere.example/', 'url_canonicalization_v1');
insert into k select 'REL', id, null from public.relationships where indicator_b_id = pg_temp.k('X2');
select gsin_test.expect_value('corrected value invalidates the exact match → needs_review', $q$
  select public.reevaluate_relationship(pg_temp.k('REL'), 'https://novatrade-capital.com/invest', 'https://elsewhere.example/', false,
                                        '92222222-2222-2222-2222-222222222222') ->> 'status' $q$, 'needs_review');
select gsin_test.expect_value('support gone → R1 URL downgraded', $q$
  select pg_temp.recalc('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg') $q$, 'downgraded');
select public.edit_indicator(pg_temp.k('X2'), '92222222-2222-2222-2222-222222222222', 'https://novatrade-capital.com/invest');
select public.apply_indicator_normalization(pg_temp.k('X2'), 'https://novatrade-capital.com/invest', 'https://novatrade-capital.com/invest', 'url_canonicalization_v1');
select gsin_test.expect_value('corrected back: re-match reuses the row, corroboration restored', $q$
  select pg_temp.rec('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg', 'R2', 'https://novatrade-capital.com/invest', 'exact_match', 1.0, null) $q$,
  'reactivated');
select gsin_test.expect_value('...and corroborated again', $q$
  select pg_temp.recalc('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg') $q$, 'corroborated');
select gsin_test.expect_value('still exactly three relationships (no duplicates)', $q$
  select count(*)::text from public.relationships where report_a_id = pg_temp.k('R1') $q$, '3');

-- ===========================================================================
-- 8. Human review
-- ===========================================================================
select gsin_test.expect_error('analyst 2 cannot confirm analyst 1''s indicator', $q$
  select public.review_corroboration('indicators', pg_temp.ind('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg'),
                                     '92222222-2222-2222-2222-222222222222', 'human-reviewed') $q$, '42501', 'review_forbidden');
select gsin_test.expect_value('analyst 1 confirms → human-reviewed; recalculation leaves it alone', $q$
  select (public.review_corroboration('indicators', pg_temp.ind('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg'),
                                      '91111111-1111-1111-1111-111111111111', 'human-reviewed') ->> 'status') $q$, 'updated');
select gsin_test.expect_value('...recalculation leaves human-reviewed alone', $q$
  select pg_temp.recalc('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg') || ',' || pg_temp.level('R1', 'HTTPS://NovaTrade-Capital.com/invest?utm_source=tg') $q$,
  'unchanged,human-reviewed');
reset role;

-- ===========================================================================
-- 9. Audit, provenance, RLS and service-role boundaries
-- ===========================================================================
select gsin_test.expect_value('audit trail of the chain (actor : action)', $q$
  select string_agg(coalesce(substr(analyst_id::text, 1, 2), 'system') || ':' || action_type, ',' order by action_type, analyst_id)
  from public.analyst_audit_log
  where target_id in (select id from public.indicators where report_id in (pg_temp.k('R1'), pg_temp.k('R2')))
     or target_id in (select id from public.relationships where report_a_id = pg_temp.k('R1')) $q$,
  '91:confirm_indicator,92:edit_indicator,92:edit_indicator,system:indicator_corroborated,system:indicator_corroborated,system:indicator_corroborated,system:indicator_corroboration_withdrawn,92:relationship_needs_review,system:relationship_reactivated');
select gsin_test.expect_value('original extraction value preserved through two corrections', $q$
  select raw_value || '|' || original_extraction_value || '|' || extraction_method from public.indicators where id = pg_temp.k('X2') $q$,
  'https://novatrade-capital.com/invest|https://novatrade-capital.com/invest|chain-test-model');
select gsin_test.expect_error('relationship provenance immutable', $q$
  update public.relationships set similarity_score = 0.5 where id = pg_temp.k('REL') $q$, 'P0001');
select gsin_test.expect_error('evidence content hash immutable', $q$
  update public.evidence_files set content_hash = repeat('c', 64) where id = pg_temp.k('E1') $q$, 'P0001');
select gsin_test.expect_error('audit log is append-only', $q$
  delete from public.analyst_audit_log where analyst_id = '92222222-2222-2222-2222-222222222222' $q$, 'P0001');

set local role authenticated;
select pg_temp.as_analyst('92222222-2222-2222-2222-222222222222');
select gsin_test.expect_value('analyst 2 reads shared intelligence (R1, its indicators and relationships, independence records)', $q$
  select (select count(*) from public.scam_reports where id = pg_temp.k('R1')) || ',' ||
         (select count(*) from public.indicators where report_id = pg_temp.k('R1')) || ',' ||
         (select count(*) from public.relationships where report_a_id = pg_temp.k('R1')) || ',' ||
         (select count(*) > 0 from public.indicator_corroboration_evidence) $q$, '1,2,3,true');
select gsin_test.expect_value('analyst 2 sees only own audit entries', $q$
  select count(*) filter (where analyst_id is distinct from '92222222-2222-2222-2222-222222222222')::text || ',' || (count(*) > 0)::text
  from public.analyst_audit_log $q$, '0,true');
select gsin_test.expect_error('analyst cannot change corroboration directly', $q$
  update public.indicators set corroboration_level = 'corroborated' where report_id = pg_temp.k('R2') $q$, '42501', 'permission denied');
select gsin_test.expect_error('analyst cannot create relationships directly', $q$
  insert into public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type, shared_normalized_value, similarity_score, normalization_rule)
  select pg_temp.k('R1'), pg_temp.k('R2'), pg_temp.ind('R1', '+1 202 555 0147'), pg_temp.ind('R2', '+1 (202) 555-0147'), 'exact_match', '+12025550147', 1.0, 'x' $q$,
  '42501', 'permission denied');
select gsin_test.expect_error('analyst cannot call any privileged chain function', $q$
  select public.record_ai_indicators(pg_temp.k('R2'), 'm', '[]') $q$, '42501');
select gsin_test.expect_error('analyst cannot update report status fields', $q$
  update public.scam_reports set matching_status = 'failed' where id = pg_temp.k('R2') $q$, '42501', 'permission denied');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot read reports', $q$ select count(*) from public.scam_reports $q$, '42501', 'permission denied');
select gsin_test.expect_error('anon cannot read indicators', $q$ select count(*) from public.indicators $q$, '42501', 'permission denied');
select gsin_test.expect_error('anon cannot read relationships', $q$ select count(*) from public.relationships $q$, '42501', 'permission denied');
select gsin_test.expect_error('anon cannot read evidence metadata', $q$ select count(*) from public.evidence_files $q$, '42501', 'permission denied');
reset role;

rollback;

-- GSIN Task 16 — catalog-wide safety guardrails (read-only, rolled back).
--
-- Earlier verification files check each privileged function and table individually. These
-- checks enumerate the catalog instead, so a future migration that forgets a REVOKE, an RLS
-- switch or a search_path is caught even if nobody writes a dedicated test for it.

begin;

\ir _helpers.sql

-- ===========================================================================
-- Privileged functions
-- ===========================================================================
select gsin_test.expect_value('no public function is executable by anon', $q$
  select coalesce(string_agg(p.proname, ',' order by p.proname), '<none>')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE') $q$, '<none>');
select gsin_test.expect_value('no public function is executable by authenticated Analysts', $q$
  select coalesce(string_agg(p.proname, ',' order by p.proname), '<none>')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'EXECUTE') $q$, '<none>');
select gsin_test.expect_value('every SECURITY DEFINER function pins an empty search_path', $q$
  select coalesce(string_agg(n.nspname || '.' || p.proname, ',' order by p.proname), '<none>')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'gsin_private') and p.prosecdef
    and not coalesce('search_path=""' = any (p.proconfig), false) $q$, '<none>');
select gsin_test.expect_value('the private schema is not usable by anon or Analysts', $q$
  select (has_schema_privilege('anon', 'gsin_private', 'USAGE') or has_schema_privilege('authenticated', 'gsin_private', 'USAGE'))::text $q$, 'false');
select gsin_test.expect_value('private-schema functions are trigger functions only (not directly callable)', $q$
  select coalesce(string_agg(p.proname, ','), '<none>') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'gsin_private' and pg_get_function_result(p.oid) <> 'trigger' $q$, '<none>');

-- ===========================================================================
-- Tables
-- ===========================================================================
select gsin_test.expect_value('row level security is enabled on every public table', $q$
  select coalesce(string_agg(c.relname, ',' order by c.relname), '<none>') from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity $q$, '<none>');
select gsin_test.expect_value('anon holds no privilege on any public table', $q$
  select coalesce(string_agg(c.relname, ',' order by c.relname), '<none>') from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') $q$, '<none>');
select gsin_test.expect_value('Analysts can never update, delete or truncate any public table', $q$
  select coalesce(string_agg(c.relname, ',' order by c.relname), '<none>') from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'UPDATE,DELETE,TRUNCATE') $q$, '<none>');
select gsin_test.expect_value('Analysts may insert only their own scam reports (all other writes go through the server)', $q$
  select coalesce(string_agg(c.relname, ',' order by c.relname), '<none>') from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'INSERT') $q$, 'scam_reports');
select gsin_test.expect_value('the audit log is append-only even for the service role', $q$
  select (has_table_privilege('service_role', 'public.analyst_audit_log', 'UPDATE')
       or has_table_privilege('service_role', 'public.analyst_audit_log', 'DELETE')
       or has_table_privilege('service_role', 'public.analyst_audit_log', 'TRUNCATE'))::text $q$, 'false');

-- ===========================================================================
-- Intelligence-safety constraints still in place
-- ===========================================================================
select gsin_test.expect_value('safety constraints exist', $q$
  select string_agg(conname, ',' order by conname) from pg_constraint
  where conname in ('similarity_lead_never_corroborated', 'investigation_reports_disclaimer_not_blank',
                    'indicators_unnormalized_must_be_flagged_or_pending', 'ice_failure_reason_consistent') $q$,
  'ice_failure_reason_consistent,indicators_unnormalized_must_be_flagged_or_pending,investigation_reports_disclaimer_not_blank,similarity_lead_never_corroborated');
select gsin_test.expect_value('the unique relationship pair index exists', $q$
  select count(*)::text from pg_indexes where schemaname = 'public' and indexname = 'relationships_unique_pair' $q$, '1');
select gsin_test.expect_value('provenance guards are attached', $q$
  select string_agg(tgname, ',' order by tgname) from pg_trigger
  where not tgisinternal and tgname in ('indicator_provenance_guard', 'relationship_provenance_guard', 'evidence_file_provenance_guard',
                                       'scam_report_attribution_guard', 'relationship_indicator_consistency') $q$,
  'evidence_file_provenance_guard,indicator_provenance_guard,relationship_indicator_consistency,relationship_provenance_guard,scam_report_attribution_guard');
select gsin_test.expect_value('the audit log rejects update, delete and truncate by trigger', $q$
  select count(*)::text from pg_trigger t join pg_proc p on p.oid = t.tgfoid
  where not t.tgisinternal and t.tgrelid = 'public.analyst_audit_log'::regclass and p.proname = 'reject_audit_log_mutation' $q$, '2');

-- ===========================================================================
-- Storage
-- ===========================================================================
select gsin_test.expect_value('evidence buckets are private', $q$
  select string_agg(id || '=' || public::text, ',' order by id) from storage.buckets where id in ('evidence', 'evidence-uploads') $q$,
  'evidence=false,evidence-uploads=false');
select gsin_test.expect_value('no storage policy grants anon or Analysts access to evidence objects', $q$
  select coalesce(string_agg(policyname, ','), '<none>') from pg_policies
  where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE'
    and (roles && array['anon', 'authenticated', 'public']::name[]) $q$, '<none>');

rollback;

-- GSIN Task 14 — investigation report persistence.
--
-- record_investigation_report is the ONLY write path for investigation reports (service
-- role; called after AI generation and application-side validation). In one transaction it
-- independently re-validates everything that makes a report trustworthy, then writes the
-- report, its source rows and an audit entry:
--   * 2–10 distinct existing reports, each linked to another selected report by a linking
--     relationship (active, not disputed / invalidated) — the Task 13.2 selection rule;
--   * the citation markers in the summary text are re-extracted here and must equal the
--     cited id lists passed in; every selected report is cited; every cited indicator
--     belongs to a selected report; at least one cited indicator is a SHARED indicator
--     (endpoint of a linking relationship between selected reports) — Property 12;
--   * the mandatory disclaimer is present (existing CHECK).
-- A failed validation inserts nothing and returns {status:'rejected', reason}.
-- Duplicate submissions: under a transaction-scoped advisory lock per (analyst, source
-- set), an identical source set submitted by the same Analyst within 2 minutes returns the
-- existing report ({status:'duplicate'}) instead of creating another.
-- Existing tables, constraints, RLS policies and grants are unchanged.

create or replace function public.record_investigation_report(
  p_analyst_id uuid,
  p_report_ids uuid[],
  p_title text,
  p_summary text,
  p_cited_report_ids uuid[],
  p_cited_indicator_ids uuid[],
  p_disclaimer text,
  p_model_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reports  uuid[];
  v_marker_reports    uuid[];
  v_marker_indicators uuid[];
  v_count    int;
  v_existing uuid;
  v_id       uuid;
begin
  select coalesce(array_agg(distinct x order by x), '{}') into v_reports from unnest(p_report_ids) x;
  if cardinality(v_reports) < 2 or cardinality(v_reports) > 10 then
    return jsonb_build_object('status', 'rejected', 'reason', 'selection_size');
  end if;
  if not exists (select 1 from auth.users u where u.id = p_analyst_id) then
    return jsonb_build_object('status', 'rejected', 'reason', 'unknown_analyst');
  end if;
  if p_title is null or p_title !~ '\S' or char_length(p_title) > 200 or p_summary is null or p_summary !~ '\S' then
    return jsonb_build_object('status', 'rejected', 'reason', 'invalid_text');
  end if;

  -- Serialize identical submissions by the same Analyst.
  perform pg_advisory_xact_lock(hashtextextended(p_analyst_id::text || ':' || array_to_string(v_reports, ','), 0));
  select r.id into v_existing
    from public.investigation_reports r
   where r.created_by_analyst_id = p_analyst_id
     and r.generated_at > now() - interval '2 minutes'
     and (select coalesce(array_agg(s.scam_report_id order by s.scam_report_id), '{}')
            from public.investigation_report_sources s where s.investigation_report_id = r.id) = v_reports
   order by r.generated_at desc
   limit 1;
  if v_existing is not null then
    return jsonb_build_object('status', 'duplicate', 'investigation_report_id', v_existing);
  end if;

  -- Reports exist (locked against concurrent change while validating).
  perform 1 from public.scam_reports s where s.id = any (v_reports) order by s.id for share;
  select count(*) into v_count from public.scam_reports s where s.id = any (v_reports);
  if v_count <> cardinality(v_reports) then
    return jsonb_build_object('status', 'rejected', 'reason', 'unknown_report');
  end if;

  -- Selection rule: each report linked to another selected report.
  if exists (
    select 1 from unnest(v_reports) sel(id)
     where not exists (
       select 1 from public.relationships rel
        where rel.review_status = 'active'
          and rel.corroboration_level not in ('disputed', 'invalidated')
          and ((rel.report_a_id = sel.id and rel.report_b_id = any (v_reports))
            or (rel.report_b_id = sel.id and rel.report_a_id = any (v_reports))))) then
    return jsonb_build_object('status', 'rejected', 'reason', 'unlinked_report');
  end if;

  -- Citations: re-extract the markers from the stored text and compare.
  select coalesce(array_agg(distinct (m)[2]::uuid order by (m)[2]::uuid) filter (where lower((m)[1]) = 'report'), '{}'),
         coalesce(array_agg(distinct (m)[2]::uuid order by (m)[2]::uuid) filter (where lower((m)[1]) = 'indicator'), '{}')
    into v_marker_reports, v_marker_indicators
    from regexp_matches(p_summary, '\[\[(report|indicator):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]\]', 'gi') m;
  if v_marker_reports is distinct from (select coalesce(array_agg(distinct x order by x), '{}') from unnest(p_cited_report_ids) x)
     or v_marker_indicators is distinct from (select coalesce(array_agg(distinct x order by x), '{}') from unnest(p_cited_indicator_ids) x) then
    return jsonb_build_object('status', 'rejected', 'reason', 'citation_mismatch');
  end if;
  if cardinality(v_marker_reports) = 0 and cardinality(v_marker_indicators) = 0 then
    return jsonb_build_object('status', 'rejected', 'reason', 'no_citations');
  end if;
  if v_marker_reports <> v_reports then
    return jsonb_build_object('status', 'rejected', 'reason',
      case when v_marker_reports <@ v_reports then 'report_uncited' else 'unknown_citation' end);
  end if;
  if exists (select 1 from unnest(v_marker_indicators) c(id)
              where not exists (select 1 from public.indicators i where i.id = c.id and i.report_id = any (v_reports))) then
    return jsonb_build_object('status', 'rejected', 'reason', 'unknown_citation');
  end if;
  if not exists (
    select 1 from public.relationships rel
     where rel.review_status = 'active'
       and rel.corroboration_level not in ('disputed', 'invalidated')
       and rel.report_a_id = any (v_reports) and rel.report_b_id = any (v_reports)
       and (rel.indicator_a_id = any (v_marker_indicators) or rel.indicator_b_id = any (v_marker_indicators))) then
    return jsonb_build_object('status', 'rejected', 'reason', 'no_shared_indicator');
  end if;

  insert into public.investigation_reports
    (created_by_analyst_id, title, summary_text, cited_indicator_ids, cited_report_ids, disclaimer)
  values
    (p_analyst_id, p_title, p_summary, to_jsonb(v_marker_indicators), to_jsonb(v_marker_reports), p_disclaimer)
  returning id into v_id;
  insert into public.investigation_report_sources (investigation_report_id, scam_report_id)
  select v_id, x from unnest(v_reports) x;
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
  values (p_analyst_id, 'generate_investigation_report', 'investigation_reports', v_id, null,
          jsonb_build_object('source_report_ids', to_jsonb(v_reports), 'cited_indicator_count', cardinality(v_marker_indicators),
                             'summary_model', p_model_id));

  return jsonb_build_object('status', 'created', 'investigation_report_id', v_id);
end;
$$;

revoke all on function public.record_investigation_report(uuid, uuid[], text, text, uuid[], uuid[], text, text)
  from public, anon, authenticated;
grant execute on function public.record_investigation_report(uuid, uuid[], text, text, uuid[], uuid[], text, text)
  to service_role;

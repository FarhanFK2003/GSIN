-- GSIN Task 7 — matching engine support.
--
--   1. scam_reports.matching_status / matching_error / matching_updated_at — report-level
--      matching outcome ("matching pending" / failed → Retry Matching). Reset on insert.
--   2. record_relationship — the ONLY write path for new relationships (service role).
--      Under row locks it independently reads both indicators' report_id, validates the
--      proposed reports, distinct reports, eligibility and the match rule, orders the pair
--      canonically and inserts idempotently (relationships_unique_pair). Invalid pairs are
--      rejected (returned to the caller for logging) and never inserted.
--   3. reevaluate_relationship — re-checks an existing relationship against its
--      indicators' CURRENT normalized values (design: "Relationship revalidation after
--      indicator correction"). Moves review_status between 'active' and 'needs_review'
--      only; provenance columns are immutable (relationship_provenance_guard) and rows are
--      never deleted. Every transition is appended to analyst_audit_log.
--
-- 'needs_review' is the review state the design requires ("moved into a review state via
-- its mutable fields") — it was unnamed there; it is named here. corroboration_level is not
-- changed by the system: corroboration transitions are Analyst actions (Task 8), and
-- similarity leads can never be corroborated (similarity_lead_never_corroborated).
-- Existing constraints, triggers, RLS and grants are unchanged.

-- ===========================================================================
-- 1. Report-level matching status
-- ===========================================================================
alter table public.scam_reports
  add column matching_status text not null default 'pending',
  add column matching_error text,
  add column matching_updated_at timestamptz,
  add constraint scam_reports_matching_status_valid check (
    matching_status in ('pending', 'succeeded', 'failed')
  ),
  add constraint scam_reports_matching_error_max check (
    matching_error is null or char_length(matching_error) <= 500
  );

-- Extend the Task 5 insert reset so Analysts cannot pre-set the matching outcome either.
create or replace function gsin_private.reset_report_extraction_state()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.extraction_status := 'pending';
  new.extraction_error := null;
  new.extraction_updated_at := null;
  new.matching_status := 'pending';
  new.matching_error := null;
  new.matching_updated_at := null;
  return new;
end;
$$;

create index relationships_review_status_idx on public.relationships (review_status);

-- ===========================================================================
-- 2. record_relationship
-- ===========================================================================
create or replace function public.record_relationship(
  p_indicator_x uuid,
  p_report_x uuid,
  p_indicator_y uuid,
  p_report_y uuid,
  p_type public.relationship_type_enum,
  p_similarity_score double precision,
  p_similarity_algorithm text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_x      public.indicators%rowtype;
  v_y      public.indicators%rowtype;
  v_a      public.indicators%rowtype;
  v_b      public.indicators%rowtype;
  v_shared text;
  v_id     uuid;
  v_rel    public.relationships%rowtype;
begin
  -- Lock both indicators (ascending id order) and read them independently.
  perform 1 from public.indicators i
   where i.id in (p_indicator_x, p_indicator_y)
   order by i.id
   for share;
  select * into v_x from public.indicators where id = p_indicator_x;
  select * into v_y from public.indicators where id = p_indicator_y;

  if v_x.id is null or v_y.id is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'indicator_not_found');
  end if;
  -- Ownership validation: each indicator must belong to the report proposed for it.
  if v_x.report_id is distinct from p_report_x or v_y.report_id is distinct from p_report_y then
    return jsonb_build_object('status', 'rejected', 'reason', 'ownership_mismatch');
  end if;
  if v_x.report_id = v_y.report_id then
    return jsonb_build_object('status', 'rejected', 'reason', 'same_report');
  end if;
  if v_x.indicator_type <> v_y.indicator_type then
    return jsonb_build_object('status', 'rejected', 'reason', 'type_mismatch');
  end if;
  if v_x.normalized_value is null or v_y.normalized_value is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'not_normalized');
  end if;

  if p_type = 'exact_match' then
    if v_x.normalized_value <> v_y.normalized_value then
      return jsonb_build_object('status', 'rejected', 'reason', 'value_mismatch');
    end if;
    if p_similarity_score is distinct from 1.0 or p_similarity_algorithm is not null then
      return jsonb_build_object('status', 'rejected', 'reason', 'invalid_exact_metadata');
    end if;
  else
    if v_x.indicator_type <> 'url' then
      return jsonb_build_object('status', 'rejected', 'reason', 'lead_requires_url');
    end if;
    if v_x.normalized_value = v_y.normalized_value then
      return jsonb_build_object('status', 'rejected', 'reason', 'identical_values_are_exact');
    end if;
    if p_similarity_score is null or p_similarity_score <= 0 or p_similarity_score >= 1
       or p_similarity_algorithm is null or p_similarity_algorithm !~ '^[a-z0-9]+(_[a-z0-9]+)*_v[0-9]+$' then
      return jsonb_build_object('status', 'rejected', 'reason', 'invalid_lead_metadata');
    end if;
  end if;

  -- Canonical ordering: report_a_id < report_b_id.
  if v_x.report_id < v_y.report_id then
    v_a := v_x; v_b := v_y;
  else
    v_a := v_y; v_b := v_x;
  end if;
  v_shared := v_a.normalized_value;  -- exact: the shared value; lead: the report-A value

  insert into public.relationships (
    report_a_id, report_b_id, indicator_a_id, indicator_b_id, relationship_type,
    shared_normalized_value, similarity_score, normalization_rule, similarity_algorithm)
  values (
    v_a.report_id, v_b.report_id, v_a.id, v_b.id, p_type,
    v_shared, p_similarity_score, v_a.normalization_rule, p_similarity_algorithm)
  on conflict (report_a_id, report_b_id, indicator_a_id, indicator_b_id) do nothing
  returning id into v_id;

  if v_id is not null then
    return jsonb_build_object('status', 'created', 'relationship_id', v_id);
  end if;

  -- Pair already related: idempotent re-run, or reuse of a stale row.
  select * into v_rel from public.relationships
   where report_a_id = v_a.report_id and report_b_id = v_b.report_id
     and indicator_a_id = v_a.id and indicator_b_id = v_b.id
   for update;

  if v_rel.relationship_type = p_type
     and v_rel.shared_normalized_value = v_shared
     and v_rel.similarity_score = p_similarity_score
     and v_rel.normalization_rule = v_a.normalization_rule
     and v_rel.similarity_algorithm is not distinct from p_similarity_algorithm then
    if v_rel.review_status = 'needs_review' then
      update public.relationships set review_status = 'active' where id = v_rel.id;
      insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
      values (null, 'relationship_reactivated', 'relationships', v_rel.id,
              jsonb_build_object('review_status', 'needs_review'),
              jsonb_build_object('review_status', 'active', 'reason', 'rematched_with_same_provenance'));
      return jsonb_build_object('status', 'reactivated', 'relationship_id', v_rel.id);
    end if;
    return jsonb_build_object('status', 'exists', 'relationship_id', v_rel.id);
  end if;

  -- The pair matches again under DIFFERENT values; provenance is immutable and the pair is
  -- unique, so no new row can be recorded. Keep it for Analyst review and audit the fact.
  if v_rel.review_status = 'needs_review' then
    insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
    values (null, 'relationship_rematch_conflict', 'relationships', v_rel.id,
            jsonb_build_object('relationship_type', v_rel.relationship_type, 'shared_normalized_value', v_rel.shared_normalized_value),
            jsonb_build_object('relationship_type', p_type, 'normalized_value_a', v_a.normalized_value,
                               'normalized_value_b', v_b.normalized_value, 'similarity_score', p_similarity_score));
  end if;
  return jsonb_build_object('status', 'conflict', 'relationship_id', v_rel.id);
end;
$$;

-- ===========================================================================
-- 3. reevaluate_relationship
-- ===========================================================================
-- p_value_a / p_value_b: the normalized values the caller evaluated (optimistic check —
-- if either changed meanwhile, nothing is done and 'changed' is returned so the caller
-- re-evaluates). p_lead_similar: the caller's url_tld_subdomain_v1 verdict for the pair.
create or replace function public.reevaluate_relationship(
  p_relationship_id uuid,
  p_value_a text,
  p_value_b text,
  p_lead_similar boolean,
  p_actor uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rel   public.relationships%rowtype;
  v_a     public.indicators%rowtype;
  v_b     public.indicators%rowtype;
  v_valid boolean;
  v_recheck boolean;
begin
  select * into v_rel from public.relationships where id = p_relationship_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  -- Same lock order as record_relationship: indicators (share), then the relationship.
  perform 1 from public.indicators i
   where i.id in (v_rel.indicator_a_id, v_rel.indicator_b_id)
   order by i.id
   for share;
  select * into v_rel from public.relationships where id = p_relationship_id for update;
  select * into v_a from public.indicators where id = v_rel.indicator_a_id;
  select * into v_b from public.indicators where id = v_rel.indicator_b_id;

  if v_a.normalized_value is distinct from p_value_a or v_b.normalized_value is distinct from p_value_b then
    return jsonb_build_object('status', 'changed');
  end if;

  v_valid := coalesce(case v_rel.relationship_type
    when 'exact_match' then
      v_a.normalized_value is not null
      and v_a.normalized_value = v_b.normalized_value
      and v_a.normalized_value = v_rel.shared_normalized_value
      and v_a.indicator_type = v_b.indicator_type
    else
      v_a.normalized_value is not null and v_b.normalized_value is not null
      and v_a.normalized_value = v_rel.shared_normalized_value
      and v_a.normalized_value <> v_b.normalized_value
      and v_a.indicator_type = 'url' and v_b.indicator_type = 'url'
      and coalesce(p_lead_similar, false)
  end, false);

  -- Corroboration re-check (no Task 8 logic here): corroboration_level is left unchanged —
  -- transitions belong to the Corroboration Level Transition Rules — but when this
  -- relationship or either indicator carries non-default corroboration, the audit entry and
  -- the result say so, so it is surfaced for re-evaluation.
  v_recheck := v_rel.corroboration_level <> 'unverified'
               or v_a.corroboration_level = 'corroborated'
               or v_b.corroboration_level = 'corroborated';

  if not v_valid and v_rel.review_status = 'active' then
    update public.relationships set review_status = 'needs_review' where id = v_rel.id;
    insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
    values (p_actor, 'relationship_needs_review', 'relationships', v_rel.id,
            jsonb_build_object('review_status', 'active', 'corroboration_level', v_rel.corroboration_level),
            jsonb_build_object('review_status', 'needs_review', 'corroboration_level', v_rel.corroboration_level,
                               'normalized_value_a', v_a.normalized_value, 'normalized_value_b', v_b.normalized_value,
                               'corroboration_recheck_required', v_recheck));
    return jsonb_build_object('status', 'needs_review', 'corroboration_recheck_required', v_recheck);
  end if;

  if v_valid and v_rel.review_status = 'needs_review' then
    update public.relationships set review_status = 'active' where id = v_rel.id;
    insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
    values (p_actor, 'relationship_reactivated', 'relationships', v_rel.id,
            jsonb_build_object('review_status', 'needs_review'),
            jsonb_build_object('review_status', 'active', 'reason', 'values_satisfy_recorded_rule_again'));
    return jsonb_build_object('status', 'reactivated');
  end if;

  return jsonb_build_object('status', 'unchanged');
end;
$$;

revoke all on function
  public.record_relationship(uuid, uuid, uuid, uuid, public.relationship_type_enum, double precision, text),
  public.reevaluate_relationship(uuid, text, text, boolean, uuid)
from public, anon, authenticated;

grant execute on function
  public.record_relationship(uuid, uuid, uuid, uuid, public.relationship_type_enum, double precision, text),
  public.reevaluate_relationship(uuid, text, text, boolean, uuid)
to service_role;

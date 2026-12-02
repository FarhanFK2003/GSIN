-- GSIN Task 8 — independence checking, automated corroboration and Analyst review.
--
--   1. indicator_corroboration_evidence: one row per (indicator, supporting indicator).
--      Independence of a pair depends only on immutable provenance (report author,
--      evidence_file_id, evidence content_hash), so it is recorded once; the unique index
--      makes repeated / concurrent recalculation idempotent.
--   2. recalculate_indicator_corroboration — the ONLY automated writer of
--      indicators.corroboration_level. Counts qualifying independent evidence instances from
--      stored provenance and live relationship state and applies exactly two system moves:
--        unverified   → corroborated  (≥ 1 independent supporter: two independent sources)
--        corroborated → unverified    (support gone; approved Task 8 decision)
--      It never touches human-reviewed, disputed or invalidated.
--   3. review_corroboration — explicit Analyst decisions (human-reviewed / disputed /
--      invalidated) on an indicator or relationship, authorized in-transaction for the
--      involved report author(s) and audited with analyst id + timestamp.
--
-- A supporting evidence instance qualifies only through a relationship that is
--   exact_match, review_status 'active', corroboration_level not disputed/invalidated,
--   still valid (both normalized values equal the shared value),
-- with a supporting indicator that is not disputed/invalidated, and only when BOTH
-- indicators come from evidence files that differ in analyst, file and content hash.
-- Indicators without an evidence file (manual entry, report text) never count and get no
-- row (no allowed failure reason fits; approved Task 8 decision). similarity_lead and
-- needs_review relationships are never evidence.

create unique index ice_indicator_supporter_unique
  on public.indicator_corroboration_evidence (indicator_id, supporting_indicator_id);

-- ===========================================================================
-- recalculate_indicator_corroboration
-- ===========================================================================
create or replace function public.recalculate_indicator_corroboration(p_indicator_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_x        public.indicators%rowtype;
  v_x_owner  uuid;
  v_x_hash   text;
  v_sup      record;
  v_reason   text;
  v_count    integer := 0;
  v_ids      uuid[] := '{}';
  v_excluded jsonb := '[]'::jsonb;
  v_new      public.corroboration_level_enum;
begin
  -- Serializes recalculation (and Analyst review) of the same indicator.
  select * into v_x from public.indicators where id = p_indicator_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  select r.analyst_id into v_x_owner from public.scam_reports r where r.id = v_x.report_id;
  select e.content_hash into v_x_hash from public.evidence_files e where e.id = v_x.evidence_file_id;

  for v_sup in
    select y.id, y.evidence_file_id, ry.analyst_id, ey.content_hash
      from public.relationships rel
      join public.indicators y
        on y.id = case when rel.indicator_a_id = v_x.id then rel.indicator_b_id else rel.indicator_a_id end
      join public.scam_reports ry on ry.id = y.report_id
      left join public.evidence_files ey on ey.id = y.evidence_file_id
     where (rel.indicator_a_id = v_x.id or rel.indicator_b_id = v_x.id)
       and rel.relationship_type = 'exact_match'
       and rel.review_status = 'active'
       and rel.corroboration_level not in ('disputed', 'invalidated')
       and v_x.normalized_value is not null
       and v_x.normalized_value = rel.shared_normalized_value
       and y.normalized_value = rel.shared_normalized_value
       and y.corroboration_level not in ('disputed', 'invalidated')
     order by y.id
     -- Waits for an in-flight Analyst decision / re-evaluation on the relationship and
     -- re-checks it after commit, so a just-disputed relationship is never counted.
     -- Supporting indicators are not locked (avoids X↔Y lock cycles between concurrent
     -- recalculations); every change to them is followed by a recalculation of their
     -- neighbours, serialized by the per-indicator lock above.
     for share of rel
  loop
    if v_x.evidence_file_id is null or v_sup.evidence_file_id is null then
      v_excluded := v_excluded || jsonb_build_object('supporting_indicator_id', v_sup.id, 'reason', 'no_evidence_file');
      continue;
    end if;
    v_reason := case
      when v_sup.analyst_id = v_x_owner then 'same_analyst'
      when v_sup.evidence_file_id = v_x.evidence_file_id then 'same_evidence_file'
      when v_sup.content_hash = v_x_hash then 'duplicate_evidence_content'
      else null
    end;
    insert into public.indicator_corroboration_evidence
      (indicator_id, supporting_indicator_id, is_independent, independence_failure_reason)
    values (v_x.id, v_sup.id, v_reason is null, v_reason)
    on conflict (indicator_id, supporting_indicator_id) do nothing;
    if v_reason is null then
      v_count := v_count + 1;
      v_ids := v_ids || v_sup.id;
    else
      v_excluded := v_excluded || jsonb_build_object('supporting_indicator_id', v_sup.id, 'reason', v_reason);
    end if;
  end loop;

  v_new := v_x.corroboration_level;
  if v_x.corroboration_level = 'unverified' and v_count >= 1 then
    v_new := 'corroborated';
  elsif v_x.corroboration_level = 'corroborated' and v_count = 0 then
    v_new := 'unverified';
  end if;

  if v_new <> v_x.corroboration_level then
    update public.indicators set corroboration_level = v_new where id = v_x.id;
    insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
    values (null,
            case when v_new = 'corroborated' then 'indicator_corroborated' else 'indicator_corroboration_withdrawn' end,
            'indicators', v_x.id,
            jsonb_build_object('corroboration_level', v_x.corroboration_level),
            jsonb_build_object('corroboration_level', v_new, 'independent_supporters', to_jsonb(v_ids),
                               'excluded', v_excluded));
  end if;

  return jsonb_build_object(
    'status', case when v_new = v_x.corroboration_level then 'unchanged'
                   when v_new = 'corroborated' then 'corroborated' else 'downgraded' end,
    'corroboration_level', v_new,
    'independent_count', v_count,
    'excluded', v_excluded);
end;
$$;

-- ===========================================================================
-- review_corroboration (explicit Analyst decision)
-- ===========================================================================
create or replace function public.review_corroboration(
  p_target_table text,
  p_target_id uuid,
  p_analyst_id uuid,
  p_decision public.corroboration_level_enum)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_level    public.corroboration_level_enum;
  v_review   text;
  v_allowed  boolean;
  v_affected uuid[];
  v_action   text;
begin
  if p_decision not in ('human-reviewed', 'disputed', 'invalidated') then
    raise exception 'review_invalid_decision' using errcode = '22023';
  end if;

  if p_target_table = 'indicators' then
    select i.corroboration_level, i.review_status, (r.analyst_id = p_analyst_id), array[i.id]
      into v_level, v_review, v_allowed, v_affected
      from public.indicators i join public.scam_reports r on r.id = i.report_id
     where i.id = p_target_id
       for update of i;
  elsif p_target_table = 'relationships' then
    select rel.corroboration_level, rel.review_status,
           (ra.analyst_id = p_analyst_id or rb.analyst_id = p_analyst_id),
           array[rel.indicator_a_id, rel.indicator_b_id]
      into v_level, v_review, v_allowed, v_affected
      from public.relationships rel
      join public.scam_reports ra on ra.id = rel.report_a_id
      join public.scam_reports rb on rb.id = rel.report_b_id
     where rel.id = p_target_id
       for update of rel;
  else
    raise exception 'review_invalid_target' using errcode = '22023';
  end if;

  if v_level is null then
    return jsonb_build_object('status', 'not_found');
  end if;
  -- Involved report author(s) only (approved Task 8 decision).
  if not coalesce(v_allowed, false) then
    raise exception 'review_forbidden: only an author of the involved report may review' using errcode = '42501';
  end if;

  if v_level = p_decision then
    return jsonb_build_object('status', 'unchanged', 'corroboration_level', v_level, 'affected_indicator_ids', to_jsonb(v_affected));
  end if;
  -- Transition table: human-reviewed only from unverified / corroborated; any → disputed /
  -- invalidated. A needs_review relationship can be disputed or invalidated, not confirmed.
  if p_decision = 'human-reviewed' and
     (v_level not in ('unverified', 'corroborated') or (p_target_table = 'relationships' and v_review = 'needs_review')) then
    return jsonb_build_object('status', 'not_allowed', 'corroboration_level', v_level);
  end if;

  if p_target_table = 'indicators' then
    update public.indicators set corroboration_level = p_decision where id = p_target_id;
  else
    update public.relationships set corroboration_level = p_decision where id = p_target_id;
  end if;

  v_action := case p_decision when 'human-reviewed' then 'confirm' when 'disputed' then 'dispute' else 'invalidate' end
              || '_' || case p_target_table when 'indicators' then 'indicator' else 'relationship' end;
  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
  values (p_analyst_id, v_action, p_target_table, p_target_id,
          jsonb_build_object('corroboration_level', v_level),
          jsonb_build_object('corroboration_level', p_decision, 'reviewed_by', p_analyst_id, 'reviewed_at', now()));

  return jsonb_build_object('status', 'updated', 'corroboration_level', p_decision, 'affected_indicator_ids', to_jsonb(v_affected));
end;
$$;

revoke all on function
  public.recalculate_indicator_corroboration(uuid),
  public.review_corroboration(text, uuid, uuid, public.corroboration_level_enum)
from public, anon, authenticated;

grant execute on function
  public.recalculate_indicator_corroboration(uuid),
  public.review_corroboration(text, uuid, uuid, public.corroboration_level_enum)
to service_role;

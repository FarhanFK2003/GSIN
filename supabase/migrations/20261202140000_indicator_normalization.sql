-- GSIN Task 6 — indicator normalization.
--
-- The normalization engine runs on the server (TypeScript; libphonenumber-js) and writes
-- its result through this service-role-only function. It changes only normalized_value,
-- normalization_rule and — when the value cannot be normalized — review_status = 'flagged'.
-- raw_value, original_extraction_value and every provenance column are never touched (the
-- provenance trigger still guards them).
--
-- Optimistic concurrency: the result is applied only if raw_value still equals the value
-- that was normalized, under a row lock. A normalization computed before an Analyst
-- correction can therefore never overwrite the corrected indicator ('stale'); the
-- correction is normalized separately. Re-applying the same result is a no-op.
-- Seed indicators are left to the seed script.

create or replace function public.apply_indicator_normalization(
  p_indicator_id uuid,
  p_expected_raw_value text,
  p_normalized_value text,
  p_rule text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ind public.indicators%rowtype;
begin
  if p_rule is null or p_rule = 'pending_normalization' or p_rule !~ '^[a-z0-9]+(_[a-z0-9]+)*_v[0-9]+$'
     or char_length(p_rule) > 100 then
    raise exception using errcode = '22023', message = 'normalization_invalid_rule';
  end if;
  if p_normalized_value is not null
     and (p_normalized_value !~ '\S' or char_length(p_normalized_value) > 2048) then
    raise exception using errcode = '22023', message = 'normalization_invalid_value';
  end if;

  select * into v_ind from public.indicators where id = p_indicator_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_ind.extraction_method = 'seed_script' then
    return jsonb_build_object('status', 'skipped');
  end if;
  if v_ind.raw_value is distinct from p_expected_raw_value then
    return jsonb_build_object('status', 'stale');
  end if;
  if v_ind.normalized_value is not distinct from p_normalized_value
     and v_ind.normalization_rule = p_rule
     and (p_normalized_value is not null or v_ind.review_status = 'flagged') then
    return jsonb_build_object('status', 'unchanged');
  end if;

  update public.indicators
     set normalized_value = p_normalized_value,
         normalization_rule = p_rule,
         -- Unparseable → flagged for review (never matched). A successful normalization
         -- leaves review_status as it was (a low-confidence flag stays; no flag is added).
         review_status = case when p_normalized_value is null then 'flagged' else review_status end
   where id = p_indicator_id;

  return jsonb_build_object('status', case when p_normalized_value is null then 'flagged' else 'normalized' end);
end;
$$;

revoke all on function public.apply_indicator_normalization(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.apply_indicator_normalization(uuid, text, text, text)
  to service_role;

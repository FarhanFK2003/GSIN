-- GSIN Task 5 — AI indicator extraction and indicator review.
-- Approved schema changes (see design.md "AI Indicator Extraction"):
--
--   1. indicators: allow normalized_value = NULL while normalization is pending
--      (normalization_rule = 'pending_normalization'); the Task 6 normalizer fills it in.
--      NULL never matches (partial index + relationship_indicator_consistency trigger).
--   2. indicators: unique natural key for non-seed indicators so AI extraction retries and
--      repeated manual entries can never create duplicates.
--   3. evidence_files.extracted_text: server-derived text (direct text, PDF text layer or
--      AI image transcription), size-capped, reused by extraction retries.
--   4. scam_reports.extraction_status / extraction_error / extraction_updated_at:
--      report-level AI extraction outcome (Task 5.2). Always 'pending' on insert.
--   5. Service-role-only SECURITY DEFINER functions for every indicator write, each
--      re-checking report ownership and writing the audit log in the same transaction.
--
-- RLS policies, storage access and service-role grants are unchanged.

-- ===========================================================================
-- 1. Pending normalization
-- ===========================================================================
alter table public.indicators drop constraint indicators_unnormalized_must_be_flagged;

alter table public.indicators
  -- NULL normalized_value is allowed only for unparseable values (flagged) or while
  -- normalization has not run yet (pending_normalization).
  add constraint indicators_unnormalized_must_be_flagged_or_pending check (
    normalized_value is not null
    or review_status = 'flagged'
    or normalization_rule = 'pending_normalization'
  ),
  -- 'pending_normalization' must never carry a normalized value.
  add constraint indicators_pending_normalization_has_no_value check (
    normalization_rule <> 'pending_normalization' or normalized_value is null
  );

-- ===========================================================================
-- 2. Idempotency: one indicator per (report, source, type, original value)
-- ===========================================================================
-- Seed rows are excluded (they have their own seed_key idempotency). The sentinel UUID
-- stands for "extracted from the report text itself" (evidence_file_id NULL).
create unique index indicators_natural_key_idx
  on public.indicators (
    report_id,
    coalesce(evidence_file_id, '00000000-0000-0000-0000-000000000000'::uuid),
    indicator_type,
    original_extraction_value
  )
  where extraction_method <> 'seed_script';

-- ===========================================================================
-- 3. Derived evidence text (server-written; reused by retries)
-- ===========================================================================
alter table public.evidence_files
  add column extracted_text text,
  add constraint evidence_files_extracted_text_max check (
    extracted_text is null or char_length(extracted_text) <= 50000
  );

-- ===========================================================================
-- 4. Report-level extraction status
-- ===========================================================================
alter table public.scam_reports
  add column extraction_status text not null default 'pending',
  add column extraction_error text,
  add column extraction_updated_at timestamptz,
  add constraint scam_reports_extraction_status_valid check (
    extraction_status in ('pending', 'succeeded', 'failed')
  ),
  add constraint scam_reports_extraction_error_max check (
    extraction_error is null or char_length(extraction_error) <= 500
  );

-- Analysts insert their own reports (RLS insert_own_reports); the extraction outcome is
-- written only by the server. Force a clean initial state for every insert.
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
  return new;
end;
$$;

create trigger scam_reports_reset_extraction_state
  before insert on public.scam_reports
  for each row execute function gsin_private.reset_report_extraction_state();

-- ===========================================================================
-- 5. Indicator write functions (service role only)
-- ===========================================================================
-- Records AI-extracted indicators for a report. p_rows: jsonb array of
--   { "type": <indicator_type_enum>, "value": text, "confidence": 0..1,
--     "evidence_file_id": uuid | null }
-- Confidence < 0.5 → review_status 'flagged' (Property 11); corroboration starts
-- 'unverified'. Duplicates (natural key) are skipped, so retries are idempotent.
create or replace function public.record_ai_indicators(
  p_report_id uuid, p_model_id text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row      jsonb;
  v_inserted integer := 0;
  v_count    integer;
  v_conf     double precision;
begin
  if p_model_id is null or p_model_id !~ '\S' or p_model_id in ('manual_entry', 'seed_script')
     or char_length(p_model_id) > 200 then
    raise exception using errcode = '22023', message = 'ai_indicator_invalid_model_id';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception using errcode = '22023', message = 'ai_indicator_invalid_rows';
  end if;
  perform 1 from public.scam_reports r where r.id = p_report_id;
  if not found then
    raise exception using errcode = '23503', message = 'ai_indicator_unknown_report';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_conf := (v_row ->> 'confidence')::double precision;
    if v_conf is null or v_conf < 0 or v_conf > 1 or (v_row ->> 'value') is null then
      raise exception using errcode = '22023', message = 'ai_indicator_invalid_row';
    end if;
    insert into public.indicators (
      report_id, evidence_file_id, indicator_type, raw_value, normalized_value,
      normalization_rule, extraction_method, extraction_model_id, extracted_by_analyst_id,
      review_status, corroboration_level, confidence_score, original_extraction_value)
    values (
      p_report_id,
      nullif(v_row ->> 'evidence_file_id', '')::uuid,
      (v_row ->> 'type')::public.indicator_type_enum,
      v_row ->> 'value',
      null,
      'pending_normalization',
      p_model_id,
      p_model_id,
      null,
      case when v_conf < 0.5 then 'flagged' else 'pending' end,
      'unverified',
      v_conf,
      v_row ->> 'value')
    on conflict (report_id, coalesce(evidence_file_id, '00000000-0000-0000-0000-000000000000'::uuid),
                 indicator_type, original_extraction_value)
      where extraction_method <> 'seed_script'
    do nothing;
    get diagnostics v_count = row_count;
    v_inserted := v_inserted + v_count;
  end loop;

  return v_inserted;
end;
$$;

-- Converts the report's raw manual URLs / phones (Task 4 form fields) into manual_entry
-- indicators attributed to the report author. Idempotent.
create or replace function public.record_report_manual_indicators(p_report_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report   public.scam_reports%rowtype;
  v_inserted integer := 0;
  v_count    integer;
  v_value    text;
begin
  select * into v_report from public.scam_reports where id = p_report_id;
  if not found then
    raise exception using errcode = '23503', message = 'manual_indicator_unknown_report';
  end if;

  foreach v_value in array v_report.manual_urls loop
    insert into public.indicators (report_id, indicator_type, raw_value, normalized_value, normalization_rule,
      extraction_method, extracted_by_analyst_id, extraction_timestamp, original_extraction_value)
    values (p_report_id, 'url', v_value, null, 'pending_normalization',
      'manual_entry', v_report.analyst_id, v_report.created_at, v_value)
    on conflict (report_id, coalesce(evidence_file_id, '00000000-0000-0000-0000-000000000000'::uuid),
                 indicator_type, original_extraction_value)
      where extraction_method <> 'seed_script'
    do nothing;
    get diagnostics v_count = row_count;
    v_inserted := v_inserted + v_count;
  end loop;

  foreach v_value in array v_report.manual_phones loop
    insert into public.indicators (report_id, indicator_type, raw_value, normalized_value, normalization_rule,
      extraction_method, extracted_by_analyst_id, extraction_timestamp, original_extraction_value)
    values (p_report_id, 'phone_number', v_value, null, 'pending_normalization',
      'manual_entry', v_report.analyst_id, v_report.created_at, v_value)
    on conflict (report_id, coalesce(evidence_file_id, '00000000-0000-0000-0000-000000000000'::uuid),
                 indicator_type, original_extraction_value)
      where extraction_method <> 'seed_script'
    do nothing;
    get diagnostics v_count = row_count;
    v_inserted := v_inserted + v_count;
  end loop;

  return v_inserted;
end;
$$;

-- Analyst manual entry (Requirement 2.8). Only the report author may add indicators.
create or replace function public.add_manual_indicator(
  p_report_id uuid, p_analyst_id uuid, p_type public.indicator_type_enum,
  p_value text, p_evidence_file_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_id    uuid;
begin
  select r.analyst_id into v_owner from public.scam_reports r where r.id = p_report_id for share;
  if v_owner is null or v_owner is distinct from p_analyst_id then
    raise exception using errcode = '42501', message = 'indicator_forbidden: only the report author can add indicators';
  end if;
  if p_value is null or p_value !~ '\S' or char_length(p_value) > 2048 then
    raise exception using errcode = '22023', message = 'indicator_invalid_value';
  end if;

  insert into public.indicators (report_id, evidence_file_id, indicator_type, raw_value, normalized_value,
    normalization_rule, extraction_method, extracted_by_analyst_id, original_extraction_value)
  values (p_report_id, p_evidence_file_id, p_type, p_value, null,
    'pending_normalization', 'manual_entry', p_analyst_id, p_value)
  on conflict (report_id, coalesce(evidence_file_id, '00000000-0000-0000-0000-000000000000'::uuid),
               indicator_type, original_extraction_value)
    where extraction_method <> 'seed_script'
  do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
  values (p_analyst_id, 'add_manual_indicator', 'indicators', v_id, null,
          jsonb_build_object('indicator_type', p_type, 'raw_value', p_value, 'evidence_file_id', p_evidence_file_id));

  return jsonb_build_object('status', 'created', 'indicator_id', v_id);
end;
$$;

-- Analyst correction (Requirement 2.6): stores the corrected raw_value; the immutable
-- original_extraction_value is retained (provenance trigger). The correction resets
-- normalization to pending (Task 6 re-normalizes; Task 7.2 re-evaluates relationships).
create or replace function public.edit_indicator(
  p_indicator_id uuid, p_analyst_id uuid, p_raw_value text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ind   public.indicators%rowtype;
  v_owner uuid;
begin
  if p_raw_value is null or p_raw_value !~ '\S' or char_length(p_raw_value) > 2048 then
    raise exception using errcode = '22023', message = 'indicator_invalid_value';
  end if;

  select * into v_ind from public.indicators where id = p_indicator_id for update;
  if not found then
    raise exception using errcode = '42501', message = 'indicator_forbidden: indicator not found';
  end if;
  select r.analyst_id into v_owner from public.scam_reports r where r.id = v_ind.report_id;
  if v_owner is distinct from p_analyst_id or v_ind.extraction_method = 'seed_script' then
    raise exception using errcode = '42501', message = 'indicator_forbidden: only the report author can edit indicators';
  end if;
  if v_ind.raw_value = p_raw_value then
    return jsonb_build_object('status', 'unchanged');
  end if;

  update public.indicators
     set raw_value = p_raw_value,
         normalized_value = null,
         normalization_rule = 'pending_normalization',
         review_status = 'reviewed'
   where id = p_indicator_id;

  insert into public.analyst_audit_log (analyst_id, action_type, target_table, target_id, before_state, after_state)
  values (p_analyst_id, 'edit_indicator', 'indicators', p_indicator_id,
          jsonb_build_object('raw_value', v_ind.raw_value, 'normalized_value', v_ind.normalized_value,
                             'normalization_rule', v_ind.normalization_rule, 'review_status', v_ind.review_status),
          jsonb_build_object('raw_value', p_raw_value, 'normalized_value', null,
                             'normalization_rule', 'pending_normalization', 'review_status', 'reviewed'));

  return jsonb_build_object('status', 'updated');
end;
$$;

revoke all on function
  public.record_ai_indicators(uuid, text, jsonb),
  public.record_report_manual_indicators(uuid),
  public.add_manual_indicator(uuid, uuid, public.indicator_type_enum, text, uuid),
  public.edit_indicator(uuid, uuid, text)
from public, anon, authenticated;

grant execute on function
  public.record_ai_indicators(uuid, text, jsonb),
  public.record_report_manual_indicators(uuid),
  public.add_manual_indicator(uuid, uuid, public.indicator_type_enum, text, uuid),
  public.edit_indicator(uuid, uuid, text)
to service_role;

-- ===========================================================================
-- 6. AI extraction rate limiting (per report and per analyst)
-- ===========================================================================
-- Operational log of AI extraction runs (not provenance): used only to bound repeated paid
-- API calls. RLS enabled with no grants; written and read only through
-- consume_ai_extraction_quota.
create table public.ai_extraction_requests (
  id           bigint generated always as identity primary key,
  analyst_id   uuid not null references auth.users (id) on delete cascade,
  report_id    uuid not null references public.scam_reports (id) on delete cascade,
  requested_at timestamptz not null default now()
);

create index ai_extraction_requests_report_idx  on public.ai_extraction_requests (report_id, requested_at desc);
create index ai_extraction_requests_analyst_idx on public.ai_extraction_requests (analyst_id, requested_at desc);

alter table public.ai_extraction_requests enable row level security;
revoke all on table public.ai_extraction_requests from public, anon, authenticated, service_role;

-- Atomically checks both limits and records the run when allowed. Concurrent calls for the
-- same report serialize on the report row (FOR NO KEY UPDATE, as elsewhere) and calls by
-- the same analyst serialize on a transaction advisory lock — always in that order, so two
-- simultaneous requests can never both take the last slot and cannot deadlock.
create or replace function public.consume_ai_extraction_quota(
  p_report_id uuid,
  p_analyst_id uuid,
  p_report_limit integer default 3,
  p_report_window_seconds integer default 600,
  p_analyst_limit integer default 20,
  p_analyst_window_seconds integer default 3600)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner     uuid;
  v_count     integer;
  v_boundary  timestamptz;
begin
  if p_report_limit < 1 or p_analyst_limit < 1
     or p_report_window_seconds < 1 or p_analyst_window_seconds < 1 then
    raise exception using errcode = '22023', message = 'ai_quota_invalid_limits';
  end if;

  select r.analyst_id into v_owner
    from public.scam_reports r where r.id = p_report_id for no key update;
  if v_owner is null or v_owner is distinct from p_analyst_id then
    raise exception using errcode = '42501', message = 'ai_quota_forbidden: only the report author can run extraction';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('gsin_ai_quota:' || p_analyst_id::text, 0));

  -- Housekeeping: drop this analyst's records older than any window.
  delete from public.ai_extraction_requests
   where analyst_id = p_analyst_id
     and requested_at < now() - make_interval(secs => greatest(p_report_window_seconds, p_analyst_window_seconds, 86400));

  -- Per-report limit. The slot frees when the limit-th most recent run leaves the window.
  select count(*) into v_count from public.ai_extraction_requests
   where report_id = p_report_id and requested_at > now() - make_interval(secs => p_report_window_seconds);
  if v_count >= p_report_limit then
    select requested_at into v_boundary from public.ai_extraction_requests
     where report_id = p_report_id
     order by requested_at desc offset p_report_limit - 1 limit 1;
    return jsonb_build_object('allowed', false, 'scope', 'report',
      'retry_after_seconds', greatest(1, ceil(extract(epoch from
        (v_boundary + make_interval(secs => p_report_window_seconds) - now())))::integer));
  end if;

  -- Per-analyst limit (across all of the analyst's reports).
  select count(*) into v_count from public.ai_extraction_requests
   where analyst_id = p_analyst_id and requested_at > now() - make_interval(secs => p_analyst_window_seconds);
  if v_count >= p_analyst_limit then
    select requested_at into v_boundary from public.ai_extraction_requests
     where analyst_id = p_analyst_id
     order by requested_at desc offset p_analyst_limit - 1 limit 1;
    return jsonb_build_object('allowed', false, 'scope', 'analyst',
      'retry_after_seconds', greatest(1, ceil(extract(epoch from
        (v_boundary + make_interval(secs => p_analyst_window_seconds) - now())))::integer));
  end if;

  insert into public.ai_extraction_requests (analyst_id, report_id) values (p_analyst_id, p_report_id);
  return jsonb_build_object('allowed', true);
end;
$$;

revoke all on function public.consume_ai_extraction_quota(uuid, uuid, integer, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_ai_extraction_quota(uuid, uuid, integer, integer, integer, integer)
  to service_role;

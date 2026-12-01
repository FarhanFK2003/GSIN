-- GSIN Task 2.2 — Provenance immutability and append-only audit log.
--
-- Trigger functions live in a private schema that is not exposed through the Supabase
-- Data API, run as SECURITY INVOKER (they need no extra privileges) and pin
-- search_path = '' so they cannot be hijacked by objects in other schemas.
-- Triggers fire for every role, including service_role: the service layer cannot
-- rewrite provenance either.

create schema if not exists gsin_private;
revoke all on schema gsin_private from public;

-- ---------------------------------------------------------------------------
-- indicators: provenance guard (design: "Provenance Integrity")
-- ---------------------------------------------------------------------------
-- Mutable after insert: raw_value (Analyst correction), normalized_value and
-- normalization_rule (re-normalization of the correction), review_status,
-- corroboration_level, confidence_score, updated_at.
-- Immutable: the five design-listed provenance fields, plus the source linkage
-- (report_id, evidence_file_id, created_at) required by Requirements 2.3 / 14.2.
-- Note: original_extraction_value must therefore be populated at INSERT time.
create or replace function gsin_private.protect_indicator_provenance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.original_extraction_value is distinct from old.original_extraction_value
     or new.extraction_method       is distinct from old.extraction_method
     or new.extraction_timestamp    is distinct from old.extraction_timestamp
     or new.extracted_by_analyst_id is distinct from old.extracted_by_analyst_id
     or new.extraction_model_id     is distinct from old.extraction_model_id
     or new.report_id               is distinct from old.report_id
     or new.evidence_file_id        is distinct from old.evidence_file_id
     or new.created_at              is distinct from old.created_at then
    raise exception 'provenance fields are immutable'
      using detail = format('indicators.id = %s', old.id),
            hint   = 'Only raw_value, normalized_value, normalization_rule, review_status, corroboration_level and confidence_score may change.';
  end if;
  return new;
end;
$$;

create trigger indicator_provenance_guard
  before update on public.indicators
  for each row execute function gsin_private.protect_indicator_provenance();

-- ---------------------------------------------------------------------------
-- Generic immutable-column guard for relationships, evidence_files, scam_reports.
-- Trigger arguments name the protected columns; unknown names raise immediately so a
-- typo can never silently disable protection.
-- ---------------------------------------------------------------------------
create or replace function gsin_private.reject_immutable_column_changes()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  old_row jsonb := to_jsonb(old);
  new_row jsonb := to_jsonb(new);
  col     text;
begin
  foreach col in array tg_argv loop
    if not (old_row ? col) then
      raise exception 'immutable-column guard on %: unknown column "%"', tg_table_name, col;
    end if;
    if (new_row -> col) is distinct from (old_row -> col) then
      raise exception 'provenance fields are immutable'
        using detail = format('%s.%s cannot be changed (id = %s)', tg_table_name, col, old_row ->> 'id');
    end if;
  end loop;
  return new;
end;
$$;

-- Relationship provenance (Requirements 3.4, 8.3, 14.2). Mutable: review_status,
-- corroboration_level.
create trigger relationship_provenance_guard
  before update on public.relationships
  for each row execute function gsin_private.reject_immutable_column_changes(
    'report_a_id', 'report_b_id', 'indicator_a_id', 'indicator_b_id',
    'relationship_type', 'shared_normalized_value', 'similarity_score',
    'normalization_rule', 'similarity_algorithm', 'discovery_timestamp'
  );

-- Evidence provenance: content_hash underpins corroboration independence.
-- Mutable: extraction_status, extraction_error.
create trigger evidence_file_provenance_guard
  before update on public.evidence_files
  for each row execute function gsin_private.reject_immutable_column_changes(
    'report_id', 'file_name', 'storage_path', 'mime_type', 'size_bytes',
    'content_hash', 'uploaded_at'
  );

-- Report attribution (Requirement 11.3).
create trigger scam_report_attribution_guard
  before update on public.scam_reports
  for each row execute function gsin_private.reject_immutable_column_changes(
    'analyst_id', 'created_at'
  );

-- ---------------------------------------------------------------------------
-- Relationship ↔ indicator consistency (cross-row; cannot be a CHECK)
-- ---------------------------------------------------------------------------
-- On every new relationship:
--   * both indicators must be normalizable (normalized_value IS NOT NULL) — an
--     unparseable indicator can never produce a relationship;
--   * both indicators must be of the same indicator_type;
--   * exact_match: both normalized values are identical and equal shared_normalized_value;
--   * similarity_lead: the normalized values differ (identical values are exact matches).
-- AFTER constraint trigger, so CHECK / unique / FK errors are reported first (FK triggers
-- are named "RI_ConstraintTrigger_*" and fire before this one). The indicator rows are
-- locked FOR SHARE until commit so they cannot change underneath the new relationship.
-- (Relationship provenance columns are immutable after insert — see above.)
create or replace function gsin_private.check_relationship_indicator_consistency()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a_type  public.indicator_type_enum;
  a_value text;
  b_type  public.indicator_type_enum;
  b_value text;
begin
  select i.indicator_type, i.normalized_value into a_type, a_value
    from public.indicators i where i.id = new.indicator_a_id for share;
  select i.indicator_type, i.normalized_value into b_type, b_value
    from public.indicators i where i.id = new.indicator_b_id for share;

  if a_value is null or b_value is null then
    raise exception using errcode = 'check_violation',
      message = 'relationship_indicator_consistency: indicators without a normalized value cannot be related';
  end if;

  if a_type <> b_type then
    raise exception using errcode = 'check_violation',
      message = 'relationship_indicator_consistency: related indicators must have the same indicator_type';
  end if;

  if new.relationship_type = 'exact_match'
     and not (a_value = b_value and a_value = new.shared_normalized_value) then
    raise exception using errcode = 'check_violation',
      message = 'relationship_indicator_consistency: exact_match requires identical normalized values equal to shared_normalized_value';
  end if;

  if new.relationship_type = 'similarity_lead' and a_value = b_value then
    raise exception using errcode = 'check_violation',
      message = 'relationship_indicator_consistency: identical normalized values are an exact_match, not a similarity_lead';
  end if;

  return null;
end;
$$;

create constraint trigger relationship_indicator_consistency
  after insert on public.relationships
  for each row execute function gsin_private.check_relationship_indicator_consistency();

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function gsin_private.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger scam_reports_set_updated_at
  before update on public.scam_reports
  for each row execute function gsin_private.set_updated_at();

create trigger indicators_set_updated_at
  before update on public.indicators
  for each row execute function gsin_private.set_updated_at();

-- ---------------------------------------------------------------------------
-- analyst_audit_log: append-only for every role
-- ---------------------------------------------------------------------------
create or replace function gsin_private.reject_audit_log_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'analyst_audit_log is append-only (% rejected)', tg_op;
end;
$$;

create trigger analyst_audit_log_append_only
  before update or delete on public.analyst_audit_log
  for each row execute function gsin_private.reject_audit_log_mutation();

create trigger analyst_audit_log_no_truncate
  before truncate on public.analyst_audit_log
  for each statement execute function gsin_private.reject_audit_log_mutation();

-- The audit timestamp is always server time; callers cannot backdate entries.
create or replace function gsin_private.stamp_audit_log_time()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.performed_at := now();
  return new;
end;
$$;

create trigger analyst_audit_log_stamp_time
  before insert on public.analyst_audit_log
  for each row execute function gsin_private.stamp_audit_log_time();

-- GSIN Task 4 — report submission and direct-to-Storage evidence uploads.
-- Source of truth: design.md "Evidence Upload Lifecycle".
--
--   1. scam_reports.manual_urls / manual_phones — raw analyst-entered values (Req 1.1).
--   2. evidence_files.extraction_path — text-extraction route per file (Task 4.3).
--   3. Ten-evidence-files-per-report trigger on evidence_files — the FINAL authority.
--   4. Private buckets: `evidence-uploads` (quarantine for unverified bytes) and `evidence`
--      (accepted evidence only), both closed to anon/authenticated.
--   5. evidence_upload_reservations — one row per authorized upload, with a database-
--      enforced state machine. Service role may only SELECT it; every write goes through
--      SECURITY DEFINER functions executable only by service_role.
--   6. Service-role-only functions for reservation lifecycle and cleanup listing.
--
-- Task 2 migrations are not modified.

-- ===========================================================================
-- 1. Manual URLs / phone numbers captured on the report form
-- ===========================================================================
alter table public.scam_reports
  add column manual_urls   text[] not null default '{}',
  add column manual_phones text[] not null default '{}',
  add constraint scam_reports_manual_urls_max
    check (cardinality(manual_urls) <= 20),
  add constraint scam_reports_manual_phones_max
    check (cardinality(manual_phones) <= 20),
  add constraint scam_reports_manual_urls_no_null
    check (array_position(manual_urls, null) is null),
  add constraint scam_reports_manual_phones_no_null
    check (array_position(manual_phones, null) is null);

-- ===========================================================================
-- 2. Extraction route per evidence file (design: EvidenceText.extractionPath)
-- ===========================================================================
alter table public.evidence_files
  add column extraction_path text,
  add constraint evidence_files_extraction_path_valid check (
    extraction_path is null
    or extraction_path in ('direct_text', 'pdf_text_layer', 'vlm_image')
  );

-- ===========================================================================
-- 3. Ten-file limit on accepted evidence (final authority; unchanged by reservations)
-- ===========================================================================
-- Locks the parent report FOR NO KEY UPDATE before counting, so concurrent inserts for
-- the same report serialize; under READ COMMITTED the count (a new statement in this
-- VOLATILE function) sees rows committed by the previous lock holder.
create or replace function gsin_private.enforce_evidence_file_limit()
returns trigger
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  existing_count integer;
begin
  perform 1 from public.scam_reports r where r.id = new.report_id for no key update;
  if not found then
    return new;  -- the foreign key reports the missing report
  end if;

  select count(*) into existing_count
    from public.evidence_files e
   where e.report_id = new.report_id;

  if existing_count >= 10 then
    raise exception using
      errcode = 'check_violation',
      message = 'evidence_file_limit: a report can have at most 10 evidence files';
  end if;

  return new;
end;
$$;

create trigger evidence_files_enforce_limit
  before insert on public.evidence_files
  for each row execute function gsin_private.enforce_evidence_file_limit();

-- ===========================================================================
-- 4. Private buckets
-- ===========================================================================
-- Bucket limits mirror the application checks. They constrain uploads before bytes are
-- stored; the authoritative content check happens at finalization on the actual bytes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('evidence', 'evidence', false, 10485760,
   array['image/png', 'image/jpeg', 'image/gif', 'application/pdf', 'text/plain', 'text/csv']),
  ('evidence-uploads', 'evidence-uploads', false, 10485760,
   array['image/png', 'image/jpeg', 'image/gif', 'application/pdf', 'text/plain', 'text/csv'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- No permissive policy grants anon/authenticated anything on these buckets, so they are
-- already denied. This RESTRICTIVE policy keeps it that way even if a broad permissive
-- storage policy is added later. service_role bypasses RLS. Browser uploads use signed
-- upload tokens validated by the Storage server for one object path.
create policy "evidence_buckets_service_role_only"
  on storage.objects
  as restrictive
  for all
  to anon, authenticated
  using (bucket_id not in ('evidence', 'evidence-uploads'))
  with check (bucket_id not in ('evidence', 'evidence-uploads'));

-- ===========================================================================
-- 5. Upload reservations
-- ===========================================================================
create table public.evidence_upload_reservations (
  id                uuid primary key default gen_random_uuid(),
  report_id         uuid not null references public.scam_reports (id) on delete restrict,
  analyst_id        uuid not null references auth.users (id) on delete restrict,
  upload_path       text not null,
  original_filename text not null,
  declared_mime     text not null,
  claimed_size      integer not null,
  status            text not null default 'pending',
  lease_id          uuid,
  processing_until  timestamptz,
  evidence_file_id  uuid references public.evidence_files (id) on delete restrict,
  failure_reason    text,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default now() + interval '15 minutes',
  resolved_at       timestamptz,

  constraint eur_upload_path_key      unique (upload_path),
  constraint eur_evidence_file_id_key unique (evidence_file_id),
  constraint eur_declared_mime_allowed check (declared_mime in (
    'image/png', 'image/jpeg', 'image/gif', 'application/pdf', 'text/plain', 'text/csv'
  )),
  constraint eur_claimed_size_range check (claimed_size between 1 and 10485760),
  constraint eur_original_filename_valid check (
    original_filename ~ '\S' and char_length(original_filename) <= 255
  ),
  -- Server-generated path: <reportId>/<uuid>.<ext matching the declared type>.
  constraint eur_upload_path_format check (
    upload_path ~ (
      '^' || report_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.'
      || case declared_mime
           when 'image/png' then 'png' when 'image/jpeg' then 'jpg' when 'image/gif' then 'gif'
           when 'application/pdf' then 'pdf' when 'text/plain' then 'txt' when 'text/csv' then 'csv'
           else '__invalid__'
         end
      || '$'
    )
  ),
  constraint eur_status_valid check (
    status in ('pending', 'processing', 'finalized', 'rejected', 'expired')
  ),
  constraint eur_failure_reason_format check (
    failure_reason is null or failure_reason ~ '^[a-z_]{1,64}$'
  ),
  constraint eur_expiry_after_creation check (expires_at > created_at),
  -- Per-state column consistency.
  constraint eur_state_consistency check (
    case status
      when 'pending' then lease_id is null and processing_until is null
                          and evidence_file_id is null and failure_reason is null and resolved_at is null
      when 'processing' then lease_id is not null and processing_until is not null
                          and evidence_file_id is null and failure_reason is null and resolved_at is null
      when 'finalized' then evidence_file_id is not null and failure_reason is null and resolved_at is not null
      else evidence_file_id is null and failure_reason is not null and resolved_at is not null
    end
  )
);

create index eur_report_status_idx     on public.evidence_upload_reservations (report_id, status);
create index eur_pending_expiry_idx    on public.evidence_upload_reservations (expires_at) where status = 'pending';
create index eur_processing_lease_idx  on public.evidence_upload_reservations (processing_until) where status = 'processing';
create index eur_analyst_id_idx        on public.evidence_upload_reservations (analyst_id);

-- Capacity (advisory, earlier than the evidence trigger): accepted evidence plus active
-- reservations must stay below 10. Same per-report lock as the evidence trigger.
create or replace function gsin_private.enforce_evidence_upload_capacity()
returns trigger
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  used integer;
begin
  if new.status <> 'pending' then
    raise exception using errcode = 'check_violation',
      message = 'evidence_upload_reservation: new reservations must be pending';
  end if;

  perform 1 from public.scam_reports r where r.id = new.report_id for no key update;
  if not found then
    return new;
  end if;

  select (select count(*) from public.evidence_files e where e.report_id = new.report_id)
       + (select count(*) from public.evidence_upload_reservations x
           where x.report_id = new.report_id
             and ((x.status = 'pending' and x.expires_at > now())
               or (x.status = 'processing' and x.processing_until > now())))
    into used;

  if used >= 10 then
    raise exception using errcode = 'check_violation',
      message = 'evidence_upload_capacity: a report can have at most 10 evidence files (including uploads in progress)';
  end if;
  return new;
end;
$$;

create trigger evidence_upload_reservations_capacity
  before insert on public.evidence_upload_reservations
  for each row execute function gsin_private.enforce_evidence_upload_capacity();

-- State machine + immutability. Terminal states never change; identity columns never change.
create or replace function gsin_private.guard_evidence_upload_transition()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status in ('finalized', 'rejected', 'expired') then
    raise exception using errcode = 'check_violation',
      message = format('evidence_upload_reservation_terminal: %s reservations cannot change', old.status);
  end if;

  if (new.id, new.report_id, new.analyst_id, new.upload_path, new.original_filename,
      new.declared_mime, new.claimed_size, new.created_at, new.expires_at)
     is distinct from
     (old.id, old.report_id, old.analyst_id, old.upload_path, old.original_filename,
      old.declared_mime, old.claimed_size, old.created_at, old.expires_at) then
    raise exception using errcode = 'check_violation',
      message = 'evidence_upload_reservation_immutable: identity columns cannot change';
  end if;

  if (old.status, new.status) not in (
       ('pending', 'processing'), ('pending', 'rejected'), ('pending', 'expired'),
       ('processing', 'pending'), ('processing', 'finalized'),
       ('processing', 'rejected'), ('processing', 'expired')) then
    raise exception using errcode = 'check_violation',
      message = format('evidence_upload_reservation_transition: %s -> %s is not allowed', old.status, new.status);
  end if;

  return new;
end;
$$;

create trigger evidence_upload_reservations_transition
  before update on public.evidence_upload_reservations
  for each row execute function gsin_private.guard_evidence_upload_transition();

alter table public.evidence_upload_reservations enable row level security;
revoke all on table public.evidence_upload_reservations from public, anon, authenticated, service_role;
grant select on table public.evidence_upload_reservations to service_role;

-- ===========================================================================
-- 6. Service-role-only lifecycle functions (SECURITY DEFINER, search_path = '')
-- ===========================================================================
-- Callers pass the Analyst id obtained from getUser() on the server. Ownership is checked
-- here, inside the same transaction as the state change.

create or replace function public.reserve_evidence_upload(
  p_report_id uuid, p_analyst_id uuid, p_original_filename text,
  p_declared_mime text, p_claimed_size integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_ext   text;
  v_row   public.evidence_upload_reservations%rowtype;
begin
  select r.analyst_id into v_owner from public.scam_reports r where r.id = p_report_id;
  if v_owner is null or v_owner is distinct from p_analyst_id then
    raise exception using errcode = '42501',
      message = 'evidence_upload_forbidden: only the report author can add evidence';
  end if;

  v_ext := case p_declared_mime
             when 'image/png' then 'png' when 'image/jpeg' then 'jpg' when 'image/gif' then 'gif'
             when 'application/pdf' then 'pdf' when 'text/plain' then 'txt' when 'text/csv' then 'csv'
           end;
  if v_ext is null then
    raise exception using errcode = '22023', message = 'evidence_upload_invalid_type';
  end if;

  insert into public.evidence_upload_reservations
    (report_id, analyst_id, upload_path, original_filename, declared_mime, claimed_size)
  values
    (p_report_id, p_analyst_id, p_report_id::text || '/' || gen_random_uuid()::text || '.' || v_ext,
     p_original_filename, p_declared_mime, p_claimed_size)
  returning * into v_row;

  return jsonb_build_object(
    'reservation_id', v_row.id, 'upload_path', v_row.upload_path,
    'declared_mime', v_row.declared_mime, 'expires_at', v_row.expires_at);
end;
$$;

create or replace function public.cancel_evidence_upload(p_reservation_id uuid, p_analyst_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.evidence_upload_reservations%rowtype;
begin
  select * into v_row from public.evidence_upload_reservations
   where id = p_reservation_id for update;
  if not found or v_row.analyst_id is distinct from p_analyst_id then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_row.status = 'pending' then
    update public.evidence_upload_reservations
       set status = 'rejected', failure_reason = 'cancelled', resolved_at = now()
     where id = v_row.id;
    return jsonb_build_object('status', 'rejected');
  end if;
  return jsonb_build_object('status', v_row.status);
end;
$$;

create or replace function public.claim_evidence_upload(
  p_reservation_id uuid, p_analyst_id uuid, p_lease_seconds integer default 300)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row   public.evidence_upload_reservations%rowtype;
  v_lease uuid;
begin
  if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 600 then
    raise exception using errcode = '22023', message = 'evidence_upload_invalid_lease';
  end if;

  select * into v_row from public.evidence_upload_reservations
   where id = p_reservation_id for update;
  if not found or v_row.analyst_id is distinct from p_analyst_id then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if v_row.status = 'finalized' then
    return jsonb_build_object('outcome', 'finalized', 'evidence_file_id', v_row.evidence_file_id);
  end if;
  if v_row.status in ('rejected', 'expired') then
    return jsonb_build_object('outcome', v_row.status);
  end if;

  if v_row.status = 'processing' then
    if v_row.processing_until > now() then
      return jsonb_build_object('outcome', 'in_progress');
    end if;
    update public.evidence_upload_reservations
       set status = 'expired', failure_reason = 'lease_expired', resolved_at = now()
     where id = v_row.id;
    return jsonb_build_object('outcome', 'expired');
  end if;

  -- pending
  if v_row.expires_at <= now() then
    update public.evidence_upload_reservations
       set status = 'expired', failure_reason = 'reservation_expired', resolved_at = now()
     where id = v_row.id;
    return jsonb_build_object('outcome', 'expired');
  end if;

  v_lease := gen_random_uuid();
  update public.evidence_upload_reservations
     set status = 'processing', lease_id = v_lease,
         processing_until = now() + make_interval(secs => p_lease_seconds)
   where id = v_row.id;

  return jsonb_build_object(
    'outcome', 'claimed', 'lease_id', v_lease, 'report_id', v_row.report_id,
    'upload_path', v_row.upload_path, 'original_filename', v_row.original_filename,
    'declared_mime', v_row.declared_mime, 'claimed_size', v_row.claimed_size);
end;
$$;

create or replace function public.release_evidence_upload(p_reservation_id uuid, p_lease_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.evidence_upload_reservations%rowtype;
begin
  select * into v_row from public.evidence_upload_reservations
   where id = p_reservation_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_row.status = 'processing' and v_row.lease_id = p_lease_id then
    if v_row.expires_at > now() then
      update public.evidence_upload_reservations
         set status = 'pending', lease_id = null, processing_until = null
       where id = v_row.id;
      return jsonb_build_object('status', 'pending');
    end if;
    update public.evidence_upload_reservations
       set status = 'expired', failure_reason = 'reservation_expired', resolved_at = now()
     where id = v_row.id;
    return jsonb_build_object('status', 'expired');
  end if;
  return jsonb_build_object('status', v_row.status);
end;
$$;

-- Inserts the evidence_files row and finalizes the reservation in one transaction. The
-- unchanged ten-file trigger on evidence_files runs here; if it rejects, nothing changes.
create or replace function public.finalize_evidence_upload(
  p_reservation_id uuid, p_lease_id uuid, p_content_hash text,
  p_size_bytes integer, p_mime_type text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row      public.evidence_upload_reservations%rowtype;
  v_evidence uuid;
begin
  select * into v_row from public.evidence_upload_reservations
   where id = p_reservation_id for update;

  if not found or v_row.status <> 'processing' or v_row.lease_id is distinct from p_lease_id
     or v_row.processing_until <= now() then
    raise exception using errcode = '55000',
      message = 'evidence_upload_not_processing: reservation is not held by this lease';
  end if;

  if p_mime_type is distinct from v_row.declared_mime or p_size_bytes is distinct from v_row.claimed_size then
    raise exception using errcode = '22023',
      message = 'evidence_upload_claim_mismatch: verified type/size differ from the reservation';
  end if;

  insert into public.evidence_files
    (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
  values
    (v_row.report_id, v_row.original_filename, v_row.upload_path, p_mime_type, p_size_bytes,
     p_content_hash,
     case p_mime_type
       when 'text/plain' then 'direct_text' when 'text/csv' then 'direct_text'
       when 'application/pdf' then 'pdf_text_layer'
       else 'vlm_image'
     end)
  returning id into v_evidence;

  update public.evidence_upload_reservations
     set status = 'finalized', evidence_file_id = v_evidence, resolved_at = now()
   where id = v_row.id;

  return jsonb_build_object('evidence_file_id', v_evidence);
end;
$$;

-- Returns the resulting status (and evidence id if finalized) so callers delete objects
-- only when the reservation is NOT finalized.
create or replace function public.reject_evidence_upload(
  p_reservation_id uuid, p_lease_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.evidence_upload_reservations%rowtype;
begin
  if p_reason is null or p_reason !~ '^[a-z_]{1,64}$' then
    raise exception using errcode = '22023', message = 'evidence_upload_invalid_reason';
  end if;

  select * into v_row from public.evidence_upload_reservations
   where id = p_reservation_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_row.status = 'processing' and v_row.lease_id = p_lease_id then
    update public.evidence_upload_reservations
       set status = 'rejected', failure_reason = p_reason, resolved_at = now()
     where id = v_row.id;
    return jsonb_build_object('status', 'rejected');
  end if;
  return jsonb_build_object('status', v_row.status, 'evidence_file_id', v_row.evidence_file_id);
end;
$$;

create or replace function public.expire_evidence_uploads(
  p_report_id uuid default null, p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with due as (
    select r.id
      from public.evidence_upload_reservations r
     where (p_report_id is null or r.report_id = p_report_id)
       and ((r.status = 'pending' and r.expires_at <= now())
         or (r.status = 'processing' and r.processing_until <= now()))
     order by r.created_at
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)
       for update skip locked
  )
  update public.evidence_upload_reservations r
     set status = 'expired',
         failure_reason = case when r.status = 'pending' then 'reservation_expired' else 'lease_expired' end,
         resolved_at = now()
    from due
   where r.id = due.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Cleanup listings (read-only, keyset-paginated by object name).
-- Quarantine: every object without an ACTIVE reservation is garbage (expired, rejected,
-- finalized leftovers, late uploads with still-valid tokens, unknown paths).
create or replace function public.list_quarantine_garbage(
  p_after text default null, p_before text default null,
  p_limit integer default 100, p_min_age_seconds integer default 120)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name
    from storage.objects o
   where o.bucket_id = 'evidence-uploads'
     and (p_after is null or o.name > p_after)
     and (p_before is null or o.name < p_before)
     and o.created_at < now() - make_interval(secs => greatest(coalesce(p_min_age_seconds, 120), 0))
     and not exists (
       select 1 from public.evidence_upload_reservations r
        where r.upload_path = o.name
          and ((r.status = 'pending' and r.expires_at > now())
            or (r.status = 'processing' and r.processing_until > now())))
   order by o.name
   limit least(greatest(coalesce(p_limit, 100), 1), 1000);
$$;

-- Evidence bucket: an object is an orphan only if NO evidence_files row references it and
-- no non-terminal reservation could still finalize it. Finalized evidence is never listed.
create or replace function public.list_evidence_orphans(
  p_after text default null, p_before text default null,
  p_limit integer default 100, p_min_age_seconds integer default 3600)
returns setof text
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name
    from storage.objects o
   where o.bucket_id = 'evidence'
     and (p_after is null or o.name > p_after)
     and (p_before is null or o.name < p_before)
     and o.created_at < now() - make_interval(secs => greatest(coalesce(p_min_age_seconds, 3600), 0))
     and not exists (select 1 from public.evidence_files e where e.storage_path = o.name)
     and not exists (
       select 1 from public.evidence_upload_reservations r
        where r.upload_path = o.name and r.status in ('pending', 'processing'))
   order by o.name
   limit least(greatest(coalesce(p_limit, 100), 1), 1000);
$$;

revoke all on function
  public.reserve_evidence_upload(uuid, uuid, text, text, integer),
  public.cancel_evidence_upload(uuid, uuid),
  public.claim_evidence_upload(uuid, uuid, integer),
  public.release_evidence_upload(uuid, uuid),
  public.finalize_evidence_upload(uuid, uuid, text, integer, text),
  public.reject_evidence_upload(uuid, uuid, text),
  public.expire_evidence_uploads(uuid, integer),
  public.list_quarantine_garbage(text, text, integer, integer),
  public.list_evidence_orphans(text, text, integer, integer)
from public, anon, authenticated;

grant execute on function
  public.reserve_evidence_upload(uuid, uuid, text, text, integer),
  public.cancel_evidence_upload(uuid, uuid),
  public.claim_evidence_upload(uuid, uuid, integer),
  public.release_evidence_upload(uuid, uuid),
  public.finalize_evidence_upload(uuid, uuid, text, integer, text),
  public.reject_evidence_upload(uuid, uuid, text),
  public.expire_evidence_uploads(uuid, integer),
  public.list_quarantine_garbage(text, text, integer, integer),
  public.list_evidence_orphans(text, text, integer, integer)
to service_role;

-- ===========================================================================
-- 7. Persistent cleanup progress (deterministic round-robin over each bucket)
-- ===========================================================================
-- Each cleanup run resumes from the last object name it reached and wraps around, so
-- every candidate is visited within a bounded number of runs even when a run exhausts its
-- time budget or a deletion batch fails. Overlapping runs may both write the cursor; any
-- written value is a valid resume point.
create table public.evidence_cleanup_progress (
  bucket     text primary key,
  last_name  text,
  updated_at timestamptz not null default now(),
  constraint evidence_cleanup_progress_bucket_valid check (bucket in ('evidence', 'evidence-uploads'))
);

alter table public.evidence_cleanup_progress enable row level security;
revoke all on table public.evidence_cleanup_progress from public, anon, authenticated, service_role;

create or replace function public.get_cleanup_cursor(p_bucket text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.last_name from public.evidence_cleanup_progress p where p.bucket = p_bucket;
$$;

create or replace function public.set_cleanup_cursor(p_bucket text, p_last_name text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.evidence_cleanup_progress (bucket, last_name, updated_at)
  values (p_bucket, p_last_name, now())
  on conflict (bucket) do update set last_name = excluded.last_name, updated_at = now();
$$;

revoke all on function public.get_cleanup_cursor(text), public.set_cleanup_cursor(text, text)
  from public, anon, authenticated;
grant execute on function public.get_cleanup_cursor(text), public.set_cleanup_cursor(text, text)
  to service_role;

-- GSIN Task 4 — database verification (single session, rolled back):
-- manual URL/phone capture, extraction_path, ten-file limit, private buckets, storage
-- policies, upload reservations (access, state machine, ownership, capacity, idempotent
-- finalization, ten-file final authority), expiry and cleanup listings.
-- Time-dependent races (leases lapsing, concurrent sessions) are verified by
-- scripts/verify-db.mjs, because now() is frozen inside one transaction.

begin;

\ir _helpers.sql

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'analyst1@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'analyst2@example.test');

-- ===========================================================================
-- Manual URLs / phones on scam_reports
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select gsin_test.expect_ok('analyst inserts own report with manual URLs and phones', $q$
  insert into public.scam_reports (id, analyst_id, title, description, manual_urls, manual_phones)
  values ('a4000000-0000-0000-0000-0000000000a4', '11111111-1111-1111-1111-111111111111',
          'Report', 'Narrative', array['https://novatrade-capital.com/invest'], array['+1 555 0147'])
$q$);

select gsin_test.expect_value('manual values stored verbatim',
  $q$ select manual_urls[1] || '|' || manual_phones[1] from public.scam_reports
      where id = 'a4000000-0000-0000-0000-0000000000a4' $q$,
  'https://novatrade-capital.com/invest|+1 555 0147');

select gsin_test.expect_ok('second report (text only) for analyst 1', $q$
  insert into public.scam_reports (id, analyst_id, title, description)
  values ('b4000000-0000-0000-0000-0000000000b4', '11111111-1111-1111-1111-111111111111', 'Text only', 'Narrative')
$q$);

select gsin_test.expect_value('default manual arrays are empty, not NULL',
  $q$ select cardinality(manual_urls)::text || '/' || cardinality(manual_phones)::text
      from public.scam_reports where id = 'b4000000-0000-0000-0000-0000000000b4' $q$, '0/0');

select gsin_test.expect_error('more than 20 manual URLs rejected', $q$
  insert into public.scam_reports (analyst_id, title, description, manual_urls)
  values ('11111111-1111-1111-1111-111111111111', 'T', 'D',
          array(select 'https://x' || g || '.example' from generate_series(1, 21) g))
$q$, '23514', 'scam_reports_manual_urls_max');

select gsin_test.expect_error('NULL manual phone element rejected', $q$
  insert into public.scam_reports (analyst_id, title, description, manual_phones)
  values ('11111111-1111-1111-1111-111111111111', 'T', 'D', array['+1 555 0147', null])
$q$, '23514', 'scam_reports_manual_phones_no_null');

select gsin_test.expect_error('analyst still cannot insert evidence metadata', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
  values ('a4000000-0000-0000-0000-0000000000a4', 'x.txt', 'a4/x.txt', 'text/plain', 1, repeat('a', 64), 'direct_text')
$q$, '42501', 'permission denied');

reset role;

-- Analyst 2's report (for ownership checks).
insert into public.scam_reports (id, analyst_id, title, description)
values ('c4000000-0000-0000-0000-0000000000c4', '22222222-2222-2222-2222-222222222222', 'Other', 'Other analyst');

-- ===========================================================================
-- extraction_path and the ten-file limit (unchanged final authority)
-- ===========================================================================
set local role service_role;

select gsin_test.expect_error('invalid extraction_path rejected', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
  values ('a4000000-0000-0000-0000-0000000000a4', 'x.txt', 'a4/bad.txt', 'text/plain', 1, repeat('a', 64), 'ocr')
$q$, '23514', 'evidence_files_extraction_path_valid');

select gsin_test.expect_ok('service_role stores 10 evidence files for one report', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
  select 'a4000000-0000-0000-0000-0000000000a4', 'f' || g || '.txt', 'a4/' || g || '.txt', 'text/plain', 1,
         lpad(to_hex(g), 64, '0'), 'direct_text'
  from generate_series(1, 10) g
$q$);

select gsin_test.expect_error('11th evidence file rejected', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
  values ('a4000000-0000-0000-0000-0000000000a4', 'f11.txt', 'a4/11.txt', 'text/plain', 1, repeat('b', 64), 'direct_text')
$q$, '23514', 'evidence_file_limit');

select gsin_test.expect_error('one multi-row INSERT of 11 files is also rejected', $q$
  insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
  select 'b4000000-0000-0000-0000-0000000000b4', 'g' || g || '.txt', 'b4/' || g || '.txt', 'text/plain', 1,
         lpad(to_hex(g), 64, '0'), 'direct_text'
  from generate_series(1, 11) g
$q$, '23514', 'evidence_file_limit');

reset role;

-- ===========================================================================
-- Private buckets and storage policies
-- ===========================================================================
select gsin_test.expect_value('both buckets private with 10 MB limit and allowlist',
  $q$ select string_agg(id || ':' || public::text || ':' || file_size_limit::text || ':' ||
                        array_to_string(allowed_mime_types, ','), ' ' order by id)
      from storage.buckets where id in ('evidence', 'evidence-uploads') $q$,
  'evidence:false:10485760:image/png,image/jpeg,image/gif,application/pdf,text/plain,text/csv '
  || 'evidence-uploads:false:10485760:image/png,image/jpeg,image/gif,application/pdf,text/plain,text/csv');

insert into storage.buckets (id, name, public) values ('gsin-test-other', 'gsin-test-other', false);
insert into storage.objects (bucket_id, name) values
  ('evidence', 'a4000000-0000-0000-0000-0000000000a4/11111111-2222-3333-4444-555555555555.txt'),
  ('evidence-uploads', 'a4000000-0000-0000-0000-0000000000a4/66666666-7777-8888-9999-000000000000.txt'),
  ('gsin-test-other', 'other.txt');

-- A future, overly broad permissive policy must not open either evidence bucket.
create policy "gsin_test_broad_permissive" on storage.objects
  for all to anon, authenticated using (true) with check (true);

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_value('authenticated cannot list evidence or quarantine objects',
  $q$ select count(*)::text from storage.objects where bucket_id in ('evidence', 'evidence-uploads') $q$, '0');
select gsin_test.expect_value('broad policy still applies to other buckets (restrictive is scoped)',
  $q$ select count(*)::text from storage.objects where bucket_id = 'gsin-test-other' $q$, '1');
select gsin_test.expect_error('authenticated cannot write into the quarantine bucket directly', $q$
  insert into storage.objects (bucket_id, name) values ('evidence-uploads', 'a4000000-0000-0000-0000-0000000000a4/evil.txt')
$q$, '42501', 'row-level security');
select gsin_test.expect_error('authenticated cannot write into the evidence bucket', $q$
  insert into storage.objects (bucket_id, name) values ('evidence', 'a4000000-0000-0000-0000-0000000000a4/evil.txt')
$q$, '42501', 'row-level security');
select gsin_test.expect_value('authenticated cannot delete evidence or quarantine objects',
  $q$ with d as (delete from storage.objects where bucket_id in ('evidence', 'evidence-uploads') returning 1)
      select count(*)::text from d $q$, '0');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_value('anon cannot list evidence or quarantine objects',
  $q$ select count(*)::text from storage.objects where bucket_id in ('evidence', 'evidence-uploads') $q$, '0');
select gsin_test.expect_error('anon cannot write into the quarantine bucket', $q$
  insert into storage.objects (bucket_id, name) values ('evidence-uploads', 'x/evil.txt')
$q$, '42501', 'row-level security');
reset role;

drop policy "gsin_test_broad_permissive" on storage.objects;
delete from storage.objects;

-- ===========================================================================
-- Reservations: access control
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_error('authenticated cannot read reservations',
  $q$ select 1 from public.evidence_upload_reservations $q$, '42501');
select gsin_test.expect_error('authenticated cannot call reserve_evidence_upload', $q$
  select public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', 'x.txt', 'text/plain', 10)
$q$, '42501');
select gsin_test.expect_error('authenticated cannot call finalize_evidence_upload', $q$
  select public.finalize_evidence_upload(gen_random_uuid(), gen_random_uuid(), repeat('a', 64), 1, 'text/plain')
$q$, '42501');
select gsin_test.expect_error('authenticated cannot call list_evidence_orphans',
  $q$ select public.list_evidence_orphans() $q$, '42501');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot read reservations',
  $q$ select 1 from public.evidence_upload_reservations $q$, '42501');
select gsin_test.expect_error('anon cannot call expire_evidence_uploads',
  $q$ select public.expire_evidence_uploads() $q$, '42501');
reset role;

set local role service_role;
select gsin_test.expect_ok('service_role can read reservations',
  $q$ select count(*) from public.evidence_upload_reservations $q$);
select gsin_test.expect_error('service_role cannot insert reservations directly (functions only)', $q$
  insert into public.evidence_upload_reservations (report_id, analyst_id, upload_path, original_filename, declared_mime, claimed_size)
  values ('b4000000-0000-0000-0000-0000000000b4', '11111111-1111-1111-1111-111111111111',
          'b4000000-0000-0000-0000-0000000000b4/11111111-2222-3333-4444-555555555555.txt', 'x.txt', 'text/plain', 1)
$q$, '42501', 'permission denied');
select gsin_test.expect_error('service_role cannot update reservations directly',
  $q$ update public.evidence_upload_reservations set status = 'finalized' $q$, '42501', 'permission denied');
select gsin_test.expect_error('service_role cannot delete reservations',
  $q$ delete from public.evidence_upload_reservations $q$, '42501', 'permission denied');

-- ===========================================================================
-- Reserve: ownership, validation, generated path, capacity
-- ===========================================================================
select gsin_test.expect_error('cannot reserve on another analyst''s report', $q$
  select public.reserve_evidence_upload('c4000000-0000-0000-0000-0000000000c4',
    '11111111-1111-1111-1111-111111111111', 'x.txt', 'text/plain', 10)
$q$, '42501', 'evidence_upload_forbidden');
select gsin_test.expect_error('cannot reserve a non-allowlisted type', $q$
  select public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', 'x.html', 'text/html', 10)
$q$, '22023', 'evidence_upload_invalid_type');
select gsin_test.expect_error('cannot reserve more than 10 MB', $q$
  select public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', 'x.pdf', 'application/pdf', 10485761)
$q$, '23514', 'eur_claimed_size_range');
select gsin_test.expect_error('cannot reserve with a blank filename', $q$
  select public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', '  ', 'text/plain', 1)
$q$, '23514', 'eur_original_filename_valid');

create temporary table t_res (name text primary key, data jsonb) on commit drop;
grant all on t_res to service_role;
reset role;
grant all on t_res to service_role;
set local role service_role;

insert into t_res select 'r1', public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
  '11111111-1111-1111-1111-111111111111', 'Chat log (victim).txt', 'text/plain', 42);

select gsin_test.expect_value('reservation path is server-generated <reportId>/<uuid>.<ext>',
  $q$ select ((data ->> 'upload_path') ~
      '^b4000000-0000-0000-0000-0000000000b4/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.txt$')::text
      from t_res where name = 'r1' $q$, 'true');
select gsin_test.expect_value('new reservation is pending for 15 minutes',
  $q$ select status || '|' || (expires_at - created_at)::text from public.evidence_upload_reservations
      where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'r1') $q$, 'pending|00:15:00');

-- Capacity: report b4 has 0 evidence; fill 9 more active reservations → 10 active.
select gsin_test.expect_ok('reserve up to 10 active uploads', $q$
  insert into t_res select 'fill' || g, public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', 'f' || g || '.txt', 'text/plain', 1)
  from generate_series(2, 10) g
$q$);
select gsin_test.expect_error('11th active reservation rejected by capacity', $q$
  select public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', 'eleven.txt', 'text/plain', 1)
$q$, '23514', 'evidence_upload_capacity');
select gsin_test.expect_error('report with 10 accepted files accepts no reservation', $q$
  select public.reserve_evidence_upload('a4000000-0000-0000-0000-0000000000a4',
    '11111111-1111-1111-1111-111111111111', 'more.txt', 'text/plain', 1)
$q$, '23514', 'evidence_upload_capacity');

-- Cancel frees capacity.
select gsin_test.expect_value('owner cancels a pending reservation',
  $q$ select public.cancel_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill10'),
      '11111111-1111-1111-1111-111111111111') ->> 'status' $q$, 'rejected');
select gsin_test.expect_value('another analyst cannot cancel it (not_found, no state leak)',
  $q$ select public.cancel_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill9'),
      '22222222-2222-2222-2222-222222222222') ->> 'status' $q$, 'not_found');
select gsin_test.expect_ok('cancelled reservation no longer counts toward capacity', $q$
  insert into t_res select 'r11', public.reserve_evidence_upload('b4000000-0000-0000-0000-0000000000b4',
    '11111111-1111-1111-1111-111111111111', 'replacement.txt', 'text/plain', 1)
$q$);

-- ===========================================================================
-- Claim / finalize / reject / release state machine
-- ===========================================================================
select gsin_test.expect_value('claim by another analyst returns not_found',
  $q$ select public.claim_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
      '22222222-2222-2222-2222-222222222222') ->> 'outcome' $q$, 'not_found');

insert into t_res select 'c1', public.claim_evidence_upload(
  (select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'), '11111111-1111-1111-1111-111111111111');

select gsin_test.expect_value('owner claims: processing with a lease and the stored claims',
  $q$ select (data ->> 'outcome') || '|' || (data ->> 'original_filename') || '|' || (data ->> 'declared_mime')
             || '|' || (data ->> 'claimed_size') || '|' || ((data ->> 'lease_id') is not null)::text
      from t_res where name = 'c1' $q$, 'claimed|Chat log (victim).txt|text/plain|42|true');
select gsin_test.expect_value('second claim while processing reports in_progress',
  $q$ select public.claim_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
      '11111111-1111-1111-1111-111111111111') ->> 'outcome' $q$, 'in_progress');

select gsin_test.expect_error('finalize with a wrong lease is refused', $q$
  select public.finalize_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
    gen_random_uuid(), repeat('a', 64), 42, 'text/plain')
$q$, '55000', 'evidence_upload_not_processing');
select gsin_test.expect_error('finalize with a different verified type is refused', $q$
  select public.finalize_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
    (select (data ->> 'lease_id')::uuid from t_res where name = 'c1'), repeat('a', 64), 42, 'image/png')
$q$, '22023', 'evidence_upload_claim_mismatch');
select gsin_test.expect_error('finalize with a different verified size is refused', $q$
  select public.finalize_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
    (select (data ->> 'lease_id')::uuid from t_res where name = 'c1'), repeat('a', 64), 43, 'text/plain')
$q$, '22023', 'evidence_upload_claim_mismatch');

insert into t_res select 'f1', public.finalize_evidence_upload(
  (select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
  (select (data ->> 'lease_id')::uuid from t_res where name = 'c1'),
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 42, 'text/plain');

select gsin_test.expect_value('finalize inserts evidence with original filename, reservation path and hash',
  $q$ select e.file_name || '|' || (e.storage_path = (select data ->> 'upload_path' from t_res where name = 'r1'))::text
             || '|' || e.content_hash || '|' || e.extraction_path || '|' || e.extraction_status
      from public.evidence_files e where e.id = (select (data ->> 'evidence_file_id')::uuid from t_res where name = 'f1') $q$,
  'Chat log (victim).txt|true|ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad|direct_text|pending');
select gsin_test.expect_value('reservation is finalized and linked',
  $q$ select status || '|' || (evidence_file_id = (select (data ->> 'evidence_file_id')::uuid from t_res where name = 'f1'))::text
      from public.evidence_upload_reservations where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'r1') $q$,
  'finalized|true');
select gsin_test.expect_value('claim after finalize is idempotent (returns the same evidence id)',
  $q$ select (public.claim_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
      '11111111-1111-1111-1111-111111111111') ->> 'evidence_file_id')
      = (select data ->> 'evidence_file_id' from t_res where name = 'f1') $q$, 'true');
select gsin_test.expect_error('second finalize is refused (no duplicate evidence)', $q$
  select public.finalize_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
    (select (data ->> 'lease_id')::uuid from t_res where name = 'c1'), repeat('a', 64), 42, 'text/plain')
$q$, '55000', 'evidence_upload_not_processing');
select gsin_test.expect_value('reject after finalize reports finalized (callers must not delete)',
  $q$ select public.reject_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'r1'),
      (select (data ->> 'lease_id')::uuid from t_res where name = 'c1'), 'late_failure') ->> 'status' $q$, 'finalized');
select gsin_test.expect_value('exactly one evidence row for the reservation path',
  $q$ select count(*)::text from public.evidence_files
      where storage_path = (select data ->> 'upload_path' from t_res where name = 'r1') $q$, '1');

-- Release (object not uploaded yet) and reject.
insert into t_res select 'c2', public.claim_evidence_upload(
  (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill2'), '11111111-1111-1111-1111-111111111111');
select gsin_test.expect_value('release with a wrong lease changes nothing',
  $q$ select public.release_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill2'),
      gen_random_uuid()) ->> 'status' $q$, 'processing');
select gsin_test.expect_value('release with the lease returns to pending',
  $q$ select public.release_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill2'),
      (select (data ->> 'lease_id')::uuid from t_res where name = 'c2')) ->> 'status' $q$, 'pending');

insert into t_res select 'c3', public.claim_evidence_upload(
  (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill3'), '11111111-1111-1111-1111-111111111111');
select gsin_test.expect_value('reject with the lease',
  $q$ select public.reject_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill3'),
      (select (data ->> 'lease_id')::uuid from t_res where name = 'c3'), 'content_mismatch') ->> 'status' $q$, 'rejected');
select gsin_test.expect_value('rejected reservation cannot be claimed again',
  $q$ select public.claim_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill3'),
      '11111111-1111-1111-1111-111111111111') ->> 'outcome' $q$, 'rejected');
select gsin_test.expect_error('rejected reservation cannot be finalized', $q$
  select public.finalize_evidence_upload((select (data ->> 'reservation_id')::uuid from t_res where name = 'fill3'),
    (select (data ->> 'lease_id')::uuid from t_res where name = 'c3'), repeat('a', 64), 1, 'text/plain')
$q$, '55000', 'evidence_upload_not_processing');
select gsin_test.expect_error('reject reason must be a short code', $q$
  select public.reject_evidence_upload(gen_random_uuid(), gen_random_uuid(), 'Bad reason; DROP TABLE')
$q$, '22023', 'evidence_upload_invalid_reason');

reset role;

-- ===========================================================================
-- State-machine trigger (defence in depth, even for the table owner)
-- ===========================================================================
select gsin_test.expect_error('terminal (finalized) reservations never change', $q$
  update public.evidence_upload_reservations set failure_reason = null
  where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'r1')
$q$, '23514', 'evidence_upload_reservation_terminal');
select gsin_test.expect_error('rejected cannot return to processing', $q$
  update public.evidence_upload_reservations
     set status = 'processing', lease_id = gen_random_uuid(), processing_until = now() + interval '1 minute',
         failure_reason = null, resolved_at = null
   where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill3')
$q$, '23514', 'evidence_upload_reservation_terminal');
select gsin_test.expect_error('pending cannot jump straight to finalized', $q$
  update public.evidence_upload_reservations set status = 'finalized',
         evidence_file_id = (select (data ->> 'evidence_file_id')::uuid from t_res where name = 'f1'), resolved_at = now()
   where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill4')
$q$, '23514', 'evidence_upload_reservation_transition');
select gsin_test.expect_error('identity columns are immutable', $q$
  update public.evidence_upload_reservations set upload_path = 'b4000000-0000-0000-0000-0000000000b4/other.txt'
   where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill4')
$q$, '23514', 'evidence_upload_reservation_immutable');
select gsin_test.expect_error('reservations must start pending', $q$
  insert into public.evidence_upload_reservations (report_id, analyst_id, upload_path, original_filename, declared_mime, claimed_size, status, lease_id, processing_until)
  values ('b4000000-0000-0000-0000-0000000000b4', '11111111-1111-1111-1111-111111111111',
          'b4000000-0000-0000-0000-0000000000b4/11111111-2222-3333-4444-555555555556.txt', 'x.txt', 'text/plain', 1,
          'processing', gen_random_uuid(), now() + interval '1 minute')
$q$, '23514', 'new reservations must be pending');
select gsin_test.expect_error('server path must match the report and declared type', $q$
  insert into public.evidence_upload_reservations (report_id, analyst_id, upload_path, original_filename, declared_mime, claimed_size)
  values ('b4000000-0000-0000-0000-0000000000b4', '11111111-1111-1111-1111-111111111111',
          'a4000000-0000-0000-0000-0000000000a4/11111111-2222-3333-4444-555555555557.pdf', 'x.txt', 'text/plain', 1)
$q$, '23514', 'eur_upload_path_format');

-- ===========================================================================
-- Ten-file trigger stays the final authority, even with a valid reservation
-- ===========================================================================
-- Fixture: a pending reservation on report a4 (already 10 accepted files) inserted with
-- the capacity trigger disabled, simulating a path that bypassed the advisory check.
alter table public.evidence_upload_reservations disable trigger evidence_upload_reservations_capacity;
insert into public.evidence_upload_reservations (id, report_id, analyst_id, upload_path, original_filename, declared_mime, claimed_size)
values ('dddddddd-0000-4000-8000-000000000001', 'a4000000-0000-0000-0000-0000000000a4', '11111111-1111-1111-1111-111111111111',
        'a4000000-0000-0000-0000-0000000000a4/dddddddd-0000-4000-8000-000000000001.txt', 'bypass.txt', 'text/plain', 5);
alter table public.evidence_upload_reservations enable trigger evidence_upload_reservations_capacity;

set local role service_role;
insert into t_res select 'cd', public.claim_evidence_upload('dddddddd-0000-4000-8000-000000000001', '11111111-1111-1111-1111-111111111111');
select gsin_test.expect_error('finalize is rejected by the unchanged ten-file trigger', $q$
  select public.finalize_evidence_upload('dddddddd-0000-4000-8000-000000000001',
    (select (data ->> 'lease_id')::uuid from t_res where name = 'cd'), repeat('c', 64), 5, 'text/plain')
$q$, '23514', 'evidence_file_limit');
select gsin_test.expect_value('the failed finalize changed nothing (still processing, no evidence)',
  $q$ select status || '|' || (select count(*) from public.evidence_files where report_id = 'a4000000-0000-0000-0000-0000000000a4')::text
      from public.evidence_upload_reservations where id = 'dddddddd-0000-4000-8000-000000000001' $q$, 'processing|10');
reset role;

-- ===========================================================================
-- Expiry (fixtures with past timestamps; inserted as owner with the capacity trigger off)
-- ===========================================================================
alter table public.evidence_upload_reservations disable trigger evidence_upload_reservations_capacity;
insert into public.evidence_upload_reservations (id, report_id, analyst_id, upload_path, original_filename, declared_mime, claimed_size, created_at, expires_at)
values ('eeeeeeee-0000-4000-8000-000000000001', 'b4000000-0000-0000-0000-0000000000b4', '11111111-1111-1111-1111-111111111111',
        'b4000000-0000-0000-0000-0000000000b4/eeeeeeee-0000-4000-8000-000000000001.txt', 'old.txt', 'text/plain', 1,
        now() - interval '2 hours', now() - interval '105 minutes');
alter table public.evidence_upload_reservations enable trigger evidence_upload_reservations_capacity;
alter table public.evidence_upload_reservations disable trigger evidence_upload_reservations_transition;
update public.evidence_upload_reservations   -- simulate a crashed worker: lease long lapsed
   set status = 'processing', lease_id = gen_random_uuid(), processing_until = now() - interval '10 minutes'
 where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill5');
alter table public.evidence_upload_reservations enable trigger evidence_upload_reservations_transition;

set local role service_role;
select gsin_test.expect_value('expired pending reservation is not claimable',
  $q$ select public.claim_evidence_upload('eeeeeeee-0000-4000-8000-000000000001', '11111111-1111-1111-1111-111111111111') ->> 'outcome' $q$,
  'expired');
select gsin_test.expect_value('expire() expires lapsed processing leases',
  $q$ select public.expire_evidence_uploads()::text $q$, '1');
select gsin_test.expect_value('lapsed lease recorded as lease_expired',
  $q$ select status || '|' || failure_reason from public.evidence_upload_reservations
      where id = (select (data ->> 'reservation_id')::uuid from t_res where name = 'fill5') $q$, 'expired|lease_expired');
select gsin_test.expect_value('expire() is idempotent',
  $q$ select public.expire_evidence_uploads()::text $q$, '0');
reset role;

-- ===========================================================================
-- Cleanup listings
-- ===========================================================================
-- Quarantine objects (all older than 2 minutes unless noted):
insert into storage.objects (bucket_id, name, created_at) values
  ('evidence-uploads', (select data ->> 'upload_path' from t_res where name = 'fill6'), now() - interval '5 minutes'),   -- active pending
  ('evidence-uploads', (select data ->> 'upload_path' from t_res where name = 'fill2'), now() - interval '5 minutes'),   -- active (released → pending)
  ('evidence-uploads', 'b4000000-0000-0000-0000-0000000000b4/eeeeeeee-0000-4000-8000-000000000001.txt', now() - interval '1 hour'), -- expired
  ('evidence-uploads', (select data ->> 'upload_path' from t_res where name = 'fill3'), now() - interval '5 minutes'),   -- rejected
  ('evidence-uploads', (select data ->> 'upload_path' from t_res where name = 'r1'), now() - interval '5 minutes'),      -- finalized leftover
  ('evidence-uploads', 'b4000000-0000-0000-0000-0000000000b4/late-upload-no-reservation.txt', now() - interval '5 minutes'),
  ('evidence-uploads', 'b4000000-0000-0000-0000-0000000000b4/brand-new.txt', now());                                     -- too new

set local role service_role;
select gsin_test.expect_value('quarantine garbage = every object without an active reservation (min age 2 min)',
  $q$ select count(*)::text from public.list_quarantine_garbage() $q$, '4');
select gsin_test.expect_value('active reservations are never listed',
  $q$ select count(*)::text from public.list_quarantine_garbage() g
      where g in ((select data ->> 'upload_path' from t_res where name = 'fill6'),
                  (select data ->> 'upload_path' from t_res where name = 'fill2')) $q$, '0');
select gsin_test.expect_value('keyset pagination: first page of 2, then the rest after the cursor',
  $q$ with p1 as (select n from public.list_quarantine_garbage(null, null, 2) n),
           p2 as (select n from public.list_quarantine_garbage((select max(n) from p1), null, 100) n)
      select (select count(*) from p1)::text || '+' || (select count(*) from p2)::text $q$, '2+2');
select gsin_test.expect_value('wrap-around window (p_before) covers names below the start key',
  -- UUID path segments are hex (0-9a-f), so all sort below 'late'; only the late-upload object is excluded.
  $q$ select count(*)::text from public.list_quarantine_garbage(null, 'b4000000-0000-0000-0000-0000000000b4/late', 100) $q$, '3');
reset role;

-- Evidence-bucket objects (older than 1 hour unless noted):
insert into storage.objects (bucket_id, name, created_at) values
  ('evidence', (select data ->> 'upload_path' from t_res where name = 'r1'), now() - interval '3 hours'),  -- finalized (referenced)
  ('evidence', 'a4/1.txt', now() - interval '3 hours'),                                                     -- referenced (seed-style)
  ('evidence', (select data ->> 'upload_path' from t_res where name = 'fill3'), now() - interval '3 hours'), -- rejected, unreferenced
  ('evidence', 'a4000000-0000-0000-0000-0000000000a4/dddddddd-0000-4000-8000-000000000001.txt', now() - interval '3 hours'), -- processing
  ('evidence', 'b4000000-0000-0000-0000-0000000000b4/no-reservation-old.txt', now() - interval '3 hours'),
  ('evidence', 'b4000000-0000-0000-0000-0000000000b4/no-reservation-recent.txt', now() - interval '10 minutes');

set local role service_role;
select gsin_test.expect_value('evidence orphans: unreferenced, no live reservation, older than 1 hour',
  $q$ select string_agg(n, ',' order by n) from public.list_evidence_orphans() n $q$,
  (select (select data ->> 'upload_path' from t_res where name = 'fill3') || ',b4000000-0000-0000-0000-0000000000b4/no-reservation-old.txt')
  );
select gsin_test.expect_value('finalized / referenced evidence is never an orphan',
  $q$ select count(*)::text from public.list_evidence_orphans() n
      where n in ((select data ->> 'upload_path' from t_res where name = 'r1'), 'a4/1.txt') $q$, '0');
reset role;

-- ===========================================================================
-- Persistent cleanup progress (cursor)
-- ===========================================================================
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select gsin_test.expect_error('authenticated cannot read cleanup progress',
  $q$ select 1 from public.evidence_cleanup_progress $q$, '42501');
select gsin_test.expect_error('authenticated cannot move the cleanup cursor',
  $q$ select public.set_cleanup_cursor('evidence', 'x') $q$, '42501');
reset role;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select gsin_test.expect_error('anon cannot read the cleanup cursor',
  $q$ select public.get_cleanup_cursor('evidence') $q$, '42501');
reset role;

set local role service_role;
select gsin_test.expect_error('service_role cannot touch the progress table directly (functions only)',
  $q$ select 1 from public.evidence_cleanup_progress $q$, '42501');
select gsin_test.expect_value('cursor is NULL before the first run',
  $q$ select coalesce(public.get_cleanup_cursor('evidence-uploads'), '<null>') $q$, '<null>');
select gsin_test.expect_ok('service_role stores the cursor',
  $q$ select public.set_cleanup_cursor('evidence-uploads', 'b4000000-0000-0000-0000-0000000000b4/abc.txt') $q$);
select gsin_test.expect_ok('storing again upserts (one row per bucket)',
  $q$ select public.set_cleanup_cursor('evidence-uploads', 'b4000000-0000-0000-0000-0000000000b4/def.txt') $q$);
select gsin_test.expect_value('cursor reads back the latest value',
  $q$ select public.get_cleanup_cursor('evidence-uploads') $q$, 'b4000000-0000-0000-0000-0000000000b4/def.txt');
select gsin_test.expect_error('cursor only exists for the two evidence buckets',
  $q$ select public.set_cleanup_cursor('other-bucket', 'x') $q$, '23514', 'evidence_cleanup_progress_bucket_valid');
reset role;

do $$ begin raise notice 'ALL TASK 4 DATABASE CHECKS PASSED'; end $$;

rollback;

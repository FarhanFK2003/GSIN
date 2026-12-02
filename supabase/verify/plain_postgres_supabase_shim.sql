-- !!! VERIFICATION ONLY — NEVER RUN AGAINST A SUPABASE PROJECT !!!
--
-- Minimal stand-in for the Supabase objects the GSIN migrations depend on, so the
-- migrations and supabase/verify/schema_integrity_and_rls.sql can be exercised on a
-- disposable plain PostgreSQL database when the Supabase CLI / Docker are unavailable.
-- Real Supabase already provides all of this (with more detail); applying this file
-- there would conflict with it.
--
-- Provides: roles anon / authenticated / service_role (BYPASSRLS), schema auth,
-- auth.users, auth.uid(), auth.role() (claims read from request.jwt.claims, as in
-- Supabase), Supabase's default table grants in schema public, and a minimal storage
-- schema (storage.buckets, storage.objects with RLS enabled and API-role grants).

do $$
begin
  if exists (select 1 from pg_namespace where nspname in ('auth', 'storage')) then
    raise exception 'schema "auth" or "storage" already exists — this looks like a Supabase database; refusing to apply the shim';
  end if;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end;
$$;

create schema auth;

create table auth.users (
  id    uuid primary key,
  email text
);

create function auth.uid() returns uuid
language sql stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ),
    ''
  )::uuid
$$;

create function auth.role() returns text
language sql stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.role', true),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ),
    ''
  )::text
$$;

grant usage on schema auth   to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;

-- Supabase's historical default: new public tables are fully granted to the API roles
-- (RLS is what restricts them). The GSIN migrations revoke and re-grant explicitly, so
-- emulating this default proves those revokes are effective.
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
-- Likewise Supabase grants EXECUTE on new public functions to the API roles; the GSIN
-- migrations revoke it for service-role-only functions, which the checks verify.
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;

-- Minimal Supabase Storage tables (only the columns the GSIN migrations and checks use).
-- As in Supabase: RLS enabled on storage.objects, API roles granted table privileges,
-- no policies by default (so anon/authenticated are denied until a policy allows them).
create schema storage;

create table storage.buckets (
  id                 text primary key,
  name               text not null unique,
  public             boolean not null default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  created_at         timestamptz not null default now()
);

create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text references storage.buckets (id),
  name       text,
  owner      uuid,
  created_at timestamptz not null default now(),
  unique (bucket_id, name)
);

alter table storage.objects enable row level security;

grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.buckets, storage.objects to anon, authenticated, service_role;

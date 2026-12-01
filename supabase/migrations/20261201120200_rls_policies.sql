-- GSIN Task 2.3 — Row-Level Security and table privileges.
-- Source of truth: design.md "Row-Level Security Policies".
--
-- Model:
--   anon           — no access to any GSIN table (no grants, no policies).
--   authenticated  — every signed-in user is an Analyst (the design defines no role or
--                    profile table). Reads shared intelligence and own audit entries;
--                    the only direct write is inserting own scam_reports.
--                    No UPDATE / DELETE anywhere.
--   service_role   — trusted server layer (BYPASSRLS). Sole writer of evidence metadata
--                    (content_hash is computed server-side and underpins independence
--                    checks), indicators, relationships, corroboration evidence, audit
--                    entries and investigation reports.
--
-- Privileges are granted explicitly rather than relying on Supabase's default grants,
-- so table-level privileges and RLS both enforce the model (defence in depth).
-- Policies use `(select auth.uid())` so the value is evaluated once per statement.

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere
-- ---------------------------------------------------------------------------
alter table public.scam_reports                     enable row level security;
alter table public.evidence_files                   enable row level security;
alter table public.indicators                       enable row level security;
alter table public.relationships                    enable row level security;
alter table public.indicator_corroboration_evidence enable row level security;
alter table public.analyst_audit_log                enable row level security;
alter table public.investigation_reports            enable row level security;
alter table public.investigation_report_sources     enable row level security;

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------
revoke all on table
  public.scam_reports, public.evidence_files, public.indicators, public.relationships,
  public.indicator_corroboration_evidence, public.analyst_audit_log,
  public.investigation_reports, public.investigation_report_sources
from public, anon, authenticated, service_role;

grant select on table
  public.scam_reports, public.evidence_files, public.indicators, public.relationships,
  public.indicator_corroboration_evidence, public.analyst_audit_log,
  public.investigation_reports, public.investigation_report_sources
to authenticated;

grant insert on table public.scam_reports to authenticated;

grant select, insert, update, delete on table
  public.scam_reports, public.evidence_files, public.indicators, public.relationships,
  public.indicator_corroboration_evidence,
  public.investigation_reports, public.investigation_report_sources
to service_role;

-- Audit log is append-only even for the service layer.
grant select, insert on table public.analyst_audit_log to service_role;

-- ---------------------------------------------------------------------------
-- scam_reports: Analysts read all; insert own; no update / delete via user keys
-- ---------------------------------------------------------------------------
create policy "read_all_reports" on public.scam_reports
  for select to authenticated
  using (true);

-- seed_key is reserved for the service-role seed script; users cannot claim seed keys.
create policy "insert_own_reports" on public.scam_reports
  for insert to authenticated
  with check (analyst_id = (select auth.uid()) and seed_key is null);

-- ---------------------------------------------------------------------------
-- evidence_files: Analysts read metadata; writes are service-role only (the Task 4
-- upload Server Action authorizes the Analyst as report owner, computes content_hash
-- server-side, then inserts with the service-role client)
-- ---------------------------------------------------------------------------
create policy "read_evidence_metadata" on public.evidence_files
  for select to authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- indicators / relationships: read all; writes are service-role only
-- ---------------------------------------------------------------------------
create policy "read_all_indicators" on public.indicators
  for select to authenticated
  using (true);

create policy "read_all_relationships" on public.relationships
  for select to authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- indicator_corroboration_evidence: read all (independence-failure reasons are
-- surfaced to Analysts, Requirement 4.6); writes are service-role only
-- ---------------------------------------------------------------------------
create policy "read_corroboration_evidence" on public.indicator_corroboration_evidence
  for select to authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- analyst_audit_log: append-only; Analysts read only their own entries. Entries are
-- written exclusively by the service-role workflow (BYPASSRLS, SELECT + INSERT grant),
-- so an Analyst cannot fabricate audit history.
-- ---------------------------------------------------------------------------
create policy "read_own_audit" on public.analyst_audit_log
  for select to authenticated
  using (analyst_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- investigation_reports / sources: all Analysts read; service role persists
-- (after citation validation, Task 14)
-- ---------------------------------------------------------------------------
create policy "read_investigation_reports" on public.investigation_reports
  for select to authenticated
  using (true);

create policy "read_investigation_report_sources" on public.investigation_report_sources
  for select to authenticated
  using (true);

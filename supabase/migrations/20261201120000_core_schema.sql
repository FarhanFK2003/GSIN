-- GSIN Task 2.1 — Enum types, core tables, constraints and indexes.
-- Source of truth: .kiro/specs/gsin-fraud-intelligence-platform/design.md ("PostgreSQL DDL").
--
-- Deletion behaviour: intelligence data is never cascaded away. Every foreign key into
-- scam_reports / evidence_files / indicators is ON DELETE RESTRICT, so a report that has
-- evidence, indicators or relationships cannot be deleted (Requirements 8.4, 14.1).
-- Only investigation_report_sources cascades from its parent investigation report.
--
-- seed_key: nullable, UNIQUE (NULLs are distinct in PostgreSQL, so production rows keep
-- seed_key = NULL freely). A full UNIQUE constraint — not a partial index — is used so
-- that `INSERT ... ON CONFLICT (seed_key)` / supabase-js `upsert({ onConflict: 'seed_key' })`
-- works for the Task 11 seed script.

-- ---------------------------------------------------------------------------
-- Enum types
-- ---------------------------------------------------------------------------
create type public.indicator_type_enum as enum (
  'url', 'phone_number', 'social_media_account',
  'company_identity', 'crypto_wallet_address'
);

create type public.corroboration_level_enum as enum (
  'unverified', 'corroborated', 'human-reviewed', 'disputed', 'invalidated'
);

create type public.relationship_type_enum as enum ('exact_match', 'similarity_lead');

-- ---------------------------------------------------------------------------
-- scam_reports
-- ---------------------------------------------------------------------------
create table public.scam_reports (
  id          uuid primary key default gen_random_uuid(),
  analyst_id  uuid not null references auth.users (id) on delete restrict,
  title       text not null,
  description text not null,
  status      text not null default 'active',
  seed_key    text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  -- Requirement 1.5 / Property 10: required, non-whitespace; max 10,000 chars (design: Input Sanitization).
  constraint scam_reports_title_not_blank       check (title ~ '\S'),
  constraint scam_reports_title_max_length      check (char_length(title) <= 10000),
  constraint scam_reports_description_not_blank check (description ~ '\S'),
  constraint scam_reports_description_max_length check (char_length(description) <= 10000),
  constraint scam_reports_seed_key_not_blank    check (seed_key is null or seed_key ~ '\S'),
  constraint scam_reports_seed_key_unique       unique (seed_key)
);

create index scam_reports_analyst_id_idx on public.scam_reports (analyst_id);
create index scam_reports_created_at_idx on public.scam_reports (created_at desc);

-- ---------------------------------------------------------------------------
-- evidence_files
-- ---------------------------------------------------------------------------
create table public.evidence_files (
  id                uuid primary key default gen_random_uuid(),
  report_id         uuid not null references public.scam_reports (id) on delete restrict,
  file_name         text not null,
  storage_path      text not null,
  mime_type         text,
  size_bytes        int,
  content_hash      text not null,          -- SHA-256 (lowercase hex), computed at upload
  extraction_status text not null default 'pending',
  extraction_error  text,
  seed_key          text,
  uploaded_at       timestamptz not null default now(),

  -- Target for the composite FK that pins an indicator's evidence file to the same report.
  constraint evidence_files_id_report_id_key unique (id, report_id),
  constraint evidence_files_storage_path_key unique (storage_path),
  -- Requirement 15.4: allowlisted types, 10 MB per file.
  constraint evidence_files_mime_type_allowed check (
    mime_type is null or mime_type in (
      'image/png', 'image/jpeg', 'image/gif', 'application/pdf', 'text/plain', 'text/csv'
    )
  ),
  constraint evidence_files_size_bytes_range check (
    size_bytes is null or (size_bytes >= 0 and size_bytes <= 10485760)
  ),
  -- Identical bytes must always yield the identical string for independence checks.
  constraint evidence_files_content_hash_sha256 check (content_hash ~ '^[0-9a-f]{64}$'),
  constraint evidence_files_extraction_status_valid check (
    extraction_status in ('pending', 'succeeded', 'failed')
  ),
  constraint evidence_files_seed_key_not_blank check (seed_key is null or seed_key ~ '\S'),
  constraint evidence_files_seed_key_unique unique (seed_key)
);

create index evidence_files_report_id_idx    on public.evidence_files (report_id);
create index evidence_files_content_hash_idx on public.evidence_files (content_hash);

-- ---------------------------------------------------------------------------
-- indicators
-- ---------------------------------------------------------------------------
create table public.indicators (
  id                        uuid primary key default gen_random_uuid(),
  report_id                 uuid not null references public.scam_reports (id) on delete restrict,
  evidence_file_id          uuid,
  indicator_type            public.indicator_type_enum not null,
  raw_value                 text not null,
  -- NULL when the normalizer rejects the value (e.g. an unparseable phone number).
  -- Such indicators keep raw_value / original_extraction_value, must be flagged for
  -- review, and never match anything (see indicators_type_normalized_value_idx and the
  -- relationship_indicator_consistency trigger).
  normalized_value          text,
  normalization_rule        text not null,  -- rule applied, or attempted when normalization failed
  extraction_method         text not null,  -- AI model id, 'manual_entry', or 'seed_script'
  extraction_model_id       text,           -- NULL for manual entry
  extracted_by_analyst_id   uuid references auth.users (id) on delete restrict,
  extraction_timestamp      timestamptz not null default now(),
  review_status             text not null default 'pending',
  corroboration_level       public.corroboration_level_enum not null default 'unverified',
  confidence_score          float,
  original_extraction_value text,           -- preserved when an Analyst edits raw_value
  seed_key                  text,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),

  -- Target for the composite FKs that pin relationship indicators to their reports.
  constraint indicators_id_report_id_key unique (id, report_id),
  -- An indicator's evidence file must belong to the indicator's own report.
  -- (MATCH SIMPLE: not checked when evidence_file_id is NULL, e.g. manual entry.)
  constraint indicators_evidence_file_same_report_fkey
    foreign key (evidence_file_id, report_id)
    references public.evidence_files (id, report_id) on delete restrict,
  constraint indicators_raw_value_not_blank check (raw_value ~ '\S'),
  -- '' must not stand in for "unnormalizable": blank strings would equal each other.
  constraint indicators_normalized_value_not_blank check (
    normalized_value is null or normalized_value ~ '\S'
  ),
  -- design: unparseable values are "stored as raw indicators with review_status = 'flagged'".
  constraint indicators_unnormalized_must_be_flagged check (
    normalized_value is not null or review_status = 'flagged'
  ),
  constraint indicators_extraction_method_not_blank check (extraction_method ~ '\S'),
  constraint indicators_confidence_score_range check (
    confidence_score is null or (confidence_score >= 0 and confidence_score <= 1)
  ),
  -- Requirement 2.8: manual entries record the Analyst; no AI model is involved.
  constraint indicators_manual_entry_provenance check (
    extraction_method <> 'manual_entry'
    or (extracted_by_analyst_id is not null and extraction_model_id is null)
  ),
  constraint indicators_seed_key_not_blank check (seed_key is null or seed_key ~ '\S'),
  constraint indicators_seed_key_unique unique (seed_key)
);

create index indicators_report_id_idx        on public.indicators (report_id);
create index indicators_evidence_file_id_idx on public.indicators (evidence_file_id);
-- Exact-match lookups: same type + identical normalized value. Partial: unnormalizable
-- indicators (NULL) are not matchable, and `normalized_value = $1` implies NOT NULL, so
-- the planner can always use this index for matching queries.
create index indicators_type_normalized_value_idx
  on public.indicators (indicator_type, normalized_value)
  where normalized_value is not null;
create index indicators_corroboration_level_idx on public.indicators (corroboration_level);

-- ---------------------------------------------------------------------------
-- relationships
-- ---------------------------------------------------------------------------
-- Unordered report pairs are stored canonically: report_a_id < report_b_id. The matching
-- engine writes LEAST/GREATEST of the two report ids and the indicator belonging to each.
-- Because each indicator is pinned to its report by a composite FK, the indicator pair is
-- canonical too, so the unique index rejects (A,B) vs (B,A) duplicates.
create table public.relationships (
  id                      uuid primary key default gen_random_uuid(),
  report_a_id             uuid not null references public.scam_reports (id) on delete restrict,
  report_b_id             uuid not null references public.scam_reports (id) on delete restrict,
  indicator_a_id          uuid not null,
  indicator_b_id          uuid not null,
  relationship_type       public.relationship_type_enum not null,
  shared_normalized_value text not null,
  similarity_score        float not null default 1.0,
  normalization_rule      text,           -- required for both types (see metadata_completeness)
  similarity_algorithm    text,           -- required for similarity_lead; NULL for exact_match
  discovery_timestamp     timestamptz not null default now(),
  review_status           text not null default 'active',
  corroboration_level     public.corroboration_level_enum not null default 'unverified',
  seed_key                text,

  -- (a) canonical ordering prevents mirrored duplicate pairs
  constraint ordered_reports   check (report_a_id < report_b_id),
  -- (c) no self-relationships (implied by ordered_reports; kept explicit per design)
  constraint different_reports check (report_a_id <> report_b_id),
  -- (b) each indicator must belong to its side's report (database-enforced)
  constraint relationships_indicator_a_belongs_to_report_a_fkey
    foreign key (indicator_a_id, report_a_id)
    references public.indicators (id, report_id) on delete restrict,
  constraint relationships_indicator_b_belongs_to_report_b_fkey
    foreign key (indicator_b_id, report_b_id)
    references public.indicators (id, report_id) on delete restrict,
  -- (d) discovery-method metadata. Both types compare normalized values, so the
  -- normalization rule is always recorded; the similarity algorithm is recorded for
  -- similarity_lead only (matches design MatchResult: normalizationRule: string,
  -- similarityAlgorithm: string | null — null for exact_match).
  constraint metadata_completeness check (
    (relationship_type = 'exact_match'
       and normalization_rule is not null and similarity_algorithm is null) or
    (relationship_type = 'similarity_lead'
       and similarity_algorithm is not null and normalization_rule is not null)
  ),
  -- Property 4: score is 1.0 for exact_match and in (0, 1) for similarity_lead.
  constraint similarity_score_matches_type check (
    (relationship_type = 'exact_match' and similarity_score = 1.0) or
    (relationship_type = 'similarity_lead' and similarity_score > 0 and similarity_score < 1)
  ),
  -- (e) similarity leads never carry automated corroboration.
  constraint similarity_lead_never_corroborated check (
    relationship_type <> 'similarity_lead' or corroboration_level <> 'corroborated'
  ),
  constraint relationships_shared_value_not_blank check (shared_normalized_value ~ '\S'),
  constraint relationships_seed_key_not_blank check (seed_key is null or seed_key ~ '\S'),
  constraint relationships_seed_key_unique unique (seed_key)
);

create unique index relationships_unique_pair
  on public.relationships (report_a_id, report_b_id, indicator_a_id, indicator_b_id);
create index relationships_report_b_id_idx    on public.relationships (report_b_id);
create index relationships_indicator_a_id_idx on public.relationships (indicator_a_id);
create index relationships_indicator_b_id_idx on public.relationships (indicator_b_id);
create index relationships_discovery_timestamp_idx
  on public.relationships (discovery_timestamp desc);

-- ---------------------------------------------------------------------------
-- indicator_corroboration_evidence
-- ---------------------------------------------------------------------------
create table public.indicator_corroboration_evidence (
  id                          uuid primary key default gen_random_uuid(),
  indicator_id                uuid not null references public.indicators (id) on delete restrict,
  supporting_indicator_id     uuid not null references public.indicators (id) on delete restrict,
  is_independent              boolean not null,
  independence_failure_reason text,
  recorded_at                 timestamptz not null default now(),

  constraint ice_distinct_indicators check (indicator_id <> supporting_indicator_id),
  -- Property 8: a failed check always records one of the three reasons; a passed check none.
  -- (`is not null` is explicit: `NULL in (...)` is NULL, which a CHECK would accept.)
  constraint ice_failure_reason_consistent check (
    (is_independent and independence_failure_reason is null) or
    (not is_independent and independence_failure_reason is not null
                        and independence_failure_reason in (
      'same_analyst', 'same_evidence_file', 'duplicate_evidence_content'
    ))
  )
);

create index ice_indicator_id_idx            on public.indicator_corroboration_evidence (indicator_id);
create index ice_supporting_indicator_id_idx on public.indicator_corroboration_evidence (supporting_indicator_id);

-- ---------------------------------------------------------------------------
-- analyst_audit_log (append-only; see the provenance migration)
-- ---------------------------------------------------------------------------
create table public.analyst_audit_log (
  id           uuid primary key default gen_random_uuid(),
  analyst_id   uuid references auth.users (id) on delete restrict,  -- NULL = system process
  action_type  text not null,
  target_table text not null,
  target_id    uuid not null,
  before_state jsonb,
  after_state  jsonb,
  performed_at timestamptz not null default now(),

  constraint analyst_audit_log_action_type_not_blank  check (action_type ~ '\S'),
  constraint analyst_audit_log_target_table_not_blank check (target_table ~ '\S')
);

create index analyst_audit_log_analyst_id_idx
  on public.analyst_audit_log (analyst_id, performed_at desc);
create index analyst_audit_log_target_idx
  on public.analyst_audit_log (target_table, target_id);

-- ---------------------------------------------------------------------------
-- investigation_reports / investigation_report_sources
-- ---------------------------------------------------------------------------
create table public.investigation_reports (
  id                    uuid primary key default gen_random_uuid(),
  created_by_analyst_id uuid not null references auth.users (id) on delete restrict,
  title                 text not null,
  summary_text          text not null,
  cited_indicator_ids   jsonb not null default '[]',
  cited_report_ids      jsonb not null default '[]',
  disclaimer            text not null,
  generated_at          timestamptz not null default now(),

  constraint investigation_reports_title_not_blank      check (title ~ '\S'),
  constraint investigation_reports_summary_not_blank    check (summary_text ~ '\S'),
  -- Requirement 10.2: the disclaimer is mandatory.
  constraint investigation_reports_disclaimer_not_blank check (disclaimer ~ '\S'),
  constraint investigation_reports_cited_indicator_ids_array
    check (jsonb_typeof(cited_indicator_ids) = 'array'),
  constraint investigation_reports_cited_report_ids_array
    check (jsonb_typeof(cited_report_ids) = 'array')
);

create index investigation_reports_created_by_idx
  on public.investigation_reports (created_by_analyst_id);

create table public.investigation_report_sources (
  investigation_report_id uuid not null
    references public.investigation_reports (id) on delete cascade,
  scam_report_id          uuid not null
    references public.scam_reports (id) on delete restrict,
  primary key (investigation_report_id, scam_report_id)
);

create index investigation_report_sources_scam_report_id_idx
  on public.investigation_report_sources (scam_report_id);

// Test fixtures for the Investigation Graph (rows shaped as read through RLS).
import type { EvidenceRow, IndicatorRow, RelationshipRow, ReportRow } from "./buildGraph";

export const VIEWER = "11111111-1111-4111-8111-111111111111";
export const OTHER = "22222222-2222-4222-8222-222222222222";
export const R1 = "a0000000-0000-4000-8000-000000000001";
export const R2 = "a0000000-0000-4000-8000-000000000002";
export const R3 = "a0000000-0000-4000-8000-000000000003";
export const E1 = "e0000000-0000-4000-8000-000000000001";
export const E2 = "e0000000-0000-4000-8000-000000000002";

export const reportRows: ReportRow[] = [
  { id: R1, title: "NovaTrade investment scam", created_at: "2026-12-01T10:00:00Z", analyst_id: VIEWER, extraction_status: "succeeded", matching_status: "succeeded" },
  { id: R2, title: "Crypto platform", created_at: "2026-12-01T11:00:00Z", analyst_id: OTHER, extraction_status: "succeeded", matching_status: "succeeded" },
  { id: R3, title: "Unrelated", created_at: "2026-12-01T12:00:00Z", analyst_id: OTHER, extraction_status: "pending", matching_status: "pending" },
];

export const evidenceRows: EvidenceRow[] = [
  { id: E1, report_id: R1, file_name: "chat-r1.txt", mime_type: "text/plain", size_bytes: 120 },
  { id: E2, report_id: R2, file_name: "screenshot.png", mime_type: "image/png", size_bytes: 2048 },
];

const base = {
  normalization_rule: "url_canonicalization_v1",
  extraction_method: "model-x",
  extraction_model_id: "model-x",
  extraction_timestamp: "2026-12-01T10:05:00Z",
  review_status: "pending",
  corroboration_level: "unverified",
  confidence_score: 0.9,
};

export const indicatorRows: IndicatorRow[] = [
  { ...base, id: "i1", report_id: R1, indicator_type: "url", raw_value: "HTTPS://NovaTrade-Capital.com/invest", normalized_value: "https://novatrade-capital.com/invest", evidence_file_id: E1, corroboration_level: "corroborated" },
  { ...base, id: "i2", report_id: R2, indicator_type: "url", raw_value: "https://novatrade-capital.com/invest", normalized_value: "https://novatrade-capital.com/invest", evidence_file_id: E2, corroboration_level: "corroborated" },
  { ...base, id: "i3", report_id: R2, indicator_type: "url", raw_value: "https://www.novatrade-capital.net/invest", normalized_value: "https://www.novatrade-capital.net/invest", evidence_file_id: E2, review_status: "flagged", confidence_score: 0.4 },
  { ...base, id: "i4", report_id: R1, indicator_type: "phone_number", raw_value: "+1 202 555 0147", normalized_value: "+12025550147", normalization_rule: "phone_e164_libphonenumber_v1", extraction_method: "manual_entry", extraction_model_id: null, evidence_file_id: null, confidence_score: null, corroboration_level: "disputed" },
  { ...base, id: "i5", report_id: R2, indicator_type: "phone_number", raw_value: "+1 (202) 555-0147", normalized_value: "+12025550147", normalization_rule: "phone_e164_libphonenumber_v1", extraction_method: "manual_entry", extraction_model_id: null, evidence_file_id: null, confidence_score: null, corroboration_level: "invalidated" },
  { ...base, id: "i6", report_id: R3, indicator_type: "company_identity", raw_value: "Acme", normalized_value: "acme", normalization_rule: "company_name_casefold_v1", evidence_file_id: null, corroboration_level: "human-reviewed" },
];

const relBase = {
  report_a_id: R1,
  report_b_id: R2,
  similarity_algorithm: null,
  discovery_timestamp: "2026-12-01T11:10:00Z",
  review_status: "active",
  corroboration_level: "unverified",
};

export const relationshipRows: RelationshipRow[] = [
  { ...relBase, id: "rel-exact", indicator_a_id: "i1", indicator_b_id: "i2", relationship_type: "exact_match", shared_normalized_value: "https://novatrade-capital.com/invest", similarity_score: 1, normalization_rule: "url_canonicalization_v1" },
  { ...relBase, id: "rel-lead", indicator_a_id: "i1", indicator_b_id: "i3", relationship_type: "similarity_lead", shared_normalized_value: "https://novatrade-capital.com/invest", similarity_score: 0.7, normalization_rule: "url_canonicalization_v1", similarity_algorithm: "url_tld_subdomain_v1" },
  { ...relBase, id: "rel-review", indicator_a_id: "i4", indicator_b_id: "i5", relationship_type: "exact_match", shared_normalized_value: "+12025550147", similarity_score: 1, normalization_rule: "phone_e164_libphonenumber_v1", review_status: "needs_review", corroboration_level: "disputed" },
];

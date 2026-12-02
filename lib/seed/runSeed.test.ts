// Seed runner against an in-memory, stateful stand-in for Supabase (tables, upsert on
// seed_key, Storage, Auth admin, and the matching / corroboration RPCs). The real seed
// orchestration, production normalizer, matching engine and match rules run unchanged; the
// RPCs mirror record_relationship and recalculate_indicator_corroboration. The SQL side
// (constraints, triggers, the real functions) is verified in supabase/verify/task11_seed.sql.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase } from "@/test-utils/memorySupabase";

vi.mock("server-only", () => ({}));

const { runSeed } = await import("./runSeed");
const { EXPECTED_RELATIONSHIPS, SEED_EVIDENCE, SEED_INDICATOR_INPUTS, SEED_REPORTS } = await import("./seedPlan");

const PASSWORD = "correct-horse-battery-staple";
const now = () => new Date("2026-12-03T09:00:00Z");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("runSeed on a fresh environment", () => {
  it("creates the analysts, reports, evidence and indicators and discovers exactly the seven expected relationships", async () => {
    const db = memorySupabase();
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });

    expect(result.analysts).toEqual({ created: 2, existing: 0 });
    expect(result.reports).toEqual({ created: 3, existing: 0 });
    expect(result.evidence).toEqual({ created: 4, existing: 0, uploaded: 4, alreadyStored: 0 });
    expect(result.indicators).toEqual({ created: 15, existing: 0 });
    expect(result.matching.map((m) => m.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    expect(result.relationships.ok).toBe(true);
    expect(result.relationships.found).toHaveLength(7);
    expect(result.relationships.unexpected).toEqual([]);
    expect(result.drift).toEqual([]);
    expect(db.tables.relationships).toHaveLength(7);
    expect(db.tables.relationships.filter((r) => r.relationship_type === "similarity_lead")).toHaveLength(1);
  });

  it("records seed_script provenance, production normalization, and evidence with server-side hashes", async () => {
    const db = memorySupabase();
    await runSeed(db.client, { analystPassword: PASSWORD, now });
    const phone = db.tables.indicators.find((i) => i.seed_key === "seed:indicator:A:phone")!;
    expect(phone).toMatchObject({
      extraction_method: "seed_script",
      extraction_model_id: null,
      raw_value: "+1 202 555 0147",
      original_extraction_value: "+1 202 555 0147",
      normalized_value: "+12025550147",
      normalization_rule: "phone_e164_libphonenumber_v1",
      extraction_timestamp: "2026-12-03T09:00:00.000Z",
    });
    expect(db.tables.indicators.every((i) => i.extraction_method === "seed_script" && i.evidence_file_id)).toBe(true);
    for (const file of db.tables.evidence_files) {
      expect(file.content_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(file.storage_path).toMatch(new RegExp(`^${file.report_id}/[0-9a-f-]{36}\\.txt$`));
      expect(String(file.storage_path)).not.toContain("evidence-");
      expect(db.objects.has(file.storage_path as string)).toBe(true);
    }
    const ownerOf = (key: string) => db.tables.scam_reports.find((r) => r.seed_key === key)!.analyst_id;
    expect(ownerOf("seed:report:A")).toBe(ownerOf("seed:report:B"));
    expect(ownerOf("seed:report:C")).not.toBe(ownerOf("seed:report:A"));
    expect(db.tables.scam_reports.every((r) => r.extraction_status === "succeeded")).toBe(true);
  });

  it("demonstrates corroboration: A↔C pairs (different analysts and files) corroborate; A↔B (same analyst) do not; the lead never does", async () => {
    const db = memorySupabase();
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.corroboration).toMatchObject({
      "seed:indicator:A:phone": "corroborated",
      "seed:indicator:C:phone": "corroborated",
      "seed:indicator:A:company": "corroborated",
      "seed:indicator:B:company": "corroborated",
      "seed:indicator:C:company": "corroborated",
      "seed:indicator:A:url": "unverified",
      "seed:indicator:B:url": "unverified",
      "seed:indicator:A:telegram": "unverified",
      "seed:indicator:B:portal": "unverified",
      "seed:indicator:C:portal": "unverified",
    });
  });

  it("never prints or stores the analyst password", async () => {
    const db = memorySupabase();
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    expect(JSON.stringify(db.tables)).not.toContain(PASSWORD);
  });
});

describe("idempotency", () => {
  it("a second run creates nothing and changes no seed data", async () => {
    const db = memorySupabase();
    await runSeed(db.client, { analystPassword: PASSWORD, now });
    // Everything except the matching run's own timestamp.
    const withoutRunTimestamp = () =>
      JSON.stringify({ ...db.tables, scam_reports: db.tables.scam_reports.map((r) => ({ ...r, matching_updated_at: null })) });
    const snapshot = withoutRunTimestamp();
    const before = { ...db.log };

    const second = await runSeed(db.client, { analystPassword: PASSWORD, now });

    expect(second.analysts).toEqual({ created: 0, existing: 2 });
    expect(second.reports).toEqual({ created: 0, existing: 3 });
    expect(second.evidence).toEqual({ created: 0, existing: 4, uploaded: 0, alreadyStored: 0 });
    expect(second.indicators).toEqual({ created: 0, existing: 15 });
    expect(second.relationships.ok).toBe(true);
    expect(db.log.inserts).toBe(before.inserts);
    expect(db.log.uploads).toBe(before.uploads);
    expect(db.log.createdUsers).toBe(before.createdUsers);
    // Only the per-report matching-run bookkeeping (matching_status / matching_updated_at) is rewritten.
    expect(db.log.updates - before.updates).toBe(3);
    expect(withoutRunTimestamp()).toBe(snapshot);
  });

  it("recovers from a failed run: the next run completes without duplicates", async () => {
    const db = memorySupabase();
    db.failures.insertInto = "indicators";
    await expect(runSeed(db.client, { analystPassword: PASSWORD, now })).rejects.toThrow("simulated outage writing indicators");
    expect(db.tables.indicators).toHaveLength(0);
    expect(db.tables.evidence_files).toHaveLength(4);

    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.reports).toEqual({ created: 0, existing: 3 });
    expect(result.evidence).toMatchObject({ created: 0, existing: 4 });
    expect(result.indicators).toEqual({ created: 15, existing: 0 });
    expect(result.relationships.ok).toBe(true);
    expect(db.tables.scam_reports).toHaveLength(3);
    expect(db.tables.relationships).toHaveLength(7);
  });

  it("an object stored by a failed run (row missing) is kept, not re-uploaded or duplicated", async () => {
    const db = memorySupabase();
    db.failures.insertInto = "evidence_files";
    await expect(runSeed(db.client, { analystPassword: PASSWORD, now })).rejects.toThrow();
    expect(db.objects.size).toBe(4);
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.evidence).toEqual({ created: 4, existing: 0, uploaded: 0, alreadyStored: 4 });
    expect(db.objects.size).toBe(4);
    expect(db.tables.evidence_files).toHaveLength(4);
  });

  it("a storage outage fails the run cleanly; the next run completes", async () => {
    const db = memorySupabase();
    db.failures.uploadOnce = true;
    await expect(runSeed(db.client, { analystPassword: PASSWORD, now })).rejects.toThrow("simulated storage outage");
    expect((await runSeed(db.client, { analystPassword: PASSWORD, now })).relationships.ok).toBe(true);
  });

  it("existing seed rows that differ from the plan are reported as drift, never rewritten", async () => {
    const db = memorySupabase();
    await runSeed(db.client, { analystPassword: PASSWORD, now });
    const wallet = db.tables.indicators.find((i) => i.seed_key === "seed:indicator:A:wallet")!;
    wallet.normalized_value = "tampered";
    const result = await runSeed(db.client, { analystPassword: PASSWORD, now });
    expect(result.drift).toEqual(["seed:indicator:A:wallet: normalized value differs from the seed plan"]);
    expect(wallet.normalized_value).toBe("tampered");
  });
});

describe("plan coverage", () => {
  it("covers every report, evidence file and indicator in the plan", () => {
    expect(SEED_REPORTS.map((r) => r.seedKey)).toEqual(["seed:report:A", "seed:report:B", "seed:report:C"]);
    expect(SEED_EVIDENCE).toHaveLength(4);
    expect(SEED_INDICATOR_INPUTS).toHaveLength(15);
    expect(EXPECTED_RELATIONSHIPS).toHaveLength(7);
  });
});

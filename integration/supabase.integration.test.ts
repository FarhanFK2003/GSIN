// Task 15.1 — GENUINE Supabase integration tests (not part of `npm test`).
//
// Run against a real Supabase instance with every migration applied — `supabase start`
// (local) or a disposable project — with:
//   GSIN_IT_SUPABASE_URL, GSIN_IT_SUPABASE_ANON_KEY, GSIN_IT_SUPABASE_SERVICE_ROLE_KEY
//   npm run test:integration
// Without these variables every test is reported as SKIPPED (never as passed). Set
// GSIN_IT_REQUIRED=1 to make missing configuration a failure (CI).
//
// The real application services run against the real database, Auth, Storage and
// PostgREST; only the AI provider is mocked (no AI call is ever made). The tests create two
// uniquely named Analysts and their reports; audited rows are append-only by design and are
// left in place — use a local or throw-away project.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExtractionProvider, IndicatorExtractionResult, ProviderOutcome } from "@/lib/extraction/types";

vi.mock("server-only", () => ({}));

const url = process.env.GSIN_IT_SUPABASE_URL;
const anonKey = process.env.GSIN_IT_SUPABASE_ANON_KEY;
const serviceKey = process.env.GSIN_IT_SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anonKey && serviceKey);
const SKIP_REASON = "skipped: GSIN_IT_SUPABASE_URL / GSIN_IT_SUPABASE_ANON_KEY / GSIN_IT_SUPABASE_SERVICE_ROLE_KEY are not set";

if (!configured && process.env.GSIN_IT_REQUIRED === "1") {
  throw new Error(`Supabase integration tests are required but not configured (${SKIP_REASON}).`);
}

const { runReportExtraction } = await import("@/lib/extraction/reportExtraction");
const { authorizeEvidenceUploads, createEvidenceSignedUrl, finalizeEvidenceUpload, sha256Hex } = await import("@/lib/storage/storageService");

const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const sharedUrl = `https://it-${run}.example/invest`;
const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

interface Analyst {
  id: string;
  client: SupabaseClient;
  reportId?: string;
  evidenceId?: string;
  evidenceText?: string;
}

let admin: SupabaseClient;
let anon: SupabaseClient;
const analysts: Record<"a" | "b", Analyst> = {} as never;

function mockProvider(evidenceFileId: string): () => { ok: true; provider: ExtractionProvider } {
  const provider: ExtractionProvider = {
    modelId: "it-mock-model",
    extractIndicators: async (): Promise<ProviderOutcome<IndicatorExtractionResult[]>> => ({
      success: true,
      data: [
        // Host in upper case: normalization must canonicalize it to the shared value.
        { indicatorType: "url", rawValue: `https://IT-${run.toUpperCase()}.EXAMPLE/invest`, confidence: 0.93, evidenceFileId, extractionModelId: "it-mock-model" },
      ],
    }),
    extractTextFromImage: async () => ({ success: false, kind: "configuration", error: "not used" }),
  };
  return () => ({ ok: true, provider });
}

async function createAnalyst(key: "a" | "b"): Promise<Analyst> {
  const email = `it-${run}-${key}@gsin-it.example`;
  const password = `It-${run}-${Math.random().toString(36).slice(2)}-Pw!`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { gsin_integration_test: run } });
  if (created.error || !created.data.user) throw new Error(`creating ${key}: ${created.error?.message}`);
  const client = createClient(url!, anonKey!, noSession);
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error) throw new Error(`signing in ${key}: ${signed.error.message}`);
  return { id: created.data.user.id, client };
}

describe.skipIf(!configured)(configured ? "GSIN on a real Supabase instance" : `GSIN on a real Supabase instance [${SKIP_REASON}]`, () => {
  beforeAll(async () => {
    admin = createClient(url!, serviceKey!, noSession);
    anon = createClient(url!, anonKey!, noSession);
    analysts.a = await createAnalyst("a");
    analysts.b = await createAnalyst("b");
  }, 60_000);

  afterAll(async () => {
    await Promise.all(Object.values(analysts).map((a) => a?.client?.auth.signOut()));
  });

  it("RLS: anonymous requests are rejected", async () => {
    for (const table of ["scam_reports", "indicators", "relationships", "evidence_files", "investigation_reports"]) {
      const { data, error } = await anon.from(table).select("id").limit(1);
      expect(error, table).not.toBeNull();
      expect(data, table).toBeNull();
    }
  });

  it("submission: an Analyst creates their own report under RLS, never one for someone else", async () => {
    for (const key of ["a", "b"] as const) {
      const me = analysts[key];
      const { data, error } = await me.client
        .from("scam_reports")
        .insert({ analyst_id: me.id, title: `IT report ${key} ${run}`, description: `Fictional integration report ${key} ${run}.` })
        .select("id, extraction_status, matching_status")
        .single();
      expect(error).toBeNull();
      expect(data).toMatchObject({ extraction_status: "pending", matching_status: "pending" });
      me.reportId = data!.id;
    }
    const forged = await analysts.a.client.from("scam_reports").insert({ analyst_id: analysts.b.id, title: "forged", description: "forged" });
    expect(forged.error).not.toBeNull();
  });

  it("evidence: direct-to-Storage upload, server verification, path recorded, file retrievable via a signed URL", async () => {
    for (const key of ["a", "b"] as const) {
      const me = analysts[key];
      me.evidenceText = `[Fictional integration evidence ${key} ${run}]\nInvest at ${sharedUrl}\n`;
      const bytes = new TextEncoder().encode(me.evidenceText);
      const { grants, errors } = await authorizeEvidenceUploads(admin, me.reportId!, me.id, [
        { fileIndex: 0, originalFilename: `chat-${key}.txt`, declaredMime: "text/plain", claimedSize: bytes.length },
      ]);
      expect(errors).toEqual([]);
      const upload = await me.client.storage.from("evidence-uploads").uploadToSignedUrl(grants[0].path, grants[0].token, bytes, { contentType: "text/plain" });
      expect(upload.error).toBeNull();
      const finalized = await finalizeEvidenceUpload(admin, grants[0].uploadId, me.id);
      expect(finalized).toMatchObject({ ok: true });
      me.evidenceId = (finalized as { evidenceFileId: string }).evidenceFileId;

      const row = await me.client.from("evidence_files").select("storage_path, content_hash, extraction_status").eq("id", me.evidenceId).single();
      expect(row.data).toMatchObject({ content_hash: sha256Hex(bytes), extraction_status: "succeeded" });
      expect(row.data!.storage_path).toMatch(new RegExp(`^${me.reportId}/`));
      const signed = await createEvidenceSignedUrl(admin, row.data!.storage_path);
      expect(signed.ok).toBe(true);
      const fetched = await fetch((signed as { url: string }).url);
      expect(await fetched.text()).toBe(me.evidenceText);
    }
  }, 60_000);

  it("evidence: only the report author can add evidence", async () => {
    const { grants, errors } = await authorizeEvidenceUploads(admin, analysts.a.reportId!, analysts.b.id, [
      { fileIndex: 0, originalFilename: "x.txt", declaredMime: "text/plain", claimedSize: 10 },
    ]);
    expect(grants).toEqual([]);
    expect(errors[0]).toContain("only the report author can add evidence");
  });

  it("full submission with mocked AI: indicators stored with provenance and normalized", async () => {
    const outcome = await runReportExtraction(admin, analysts.a.reportId!, { getProvider: mockProvider(analysts.a.evidenceId!) });
    expect(outcome).toMatchObject({ status: "succeeded", indicatorsAdded: 1, matchingStatus: "succeeded" });
    const { data } = await analysts.a.client
      .from("indicators")
      .select("indicator_type, raw_value, original_extraction_value, normalized_value, normalization_rule, extraction_method, extraction_model_id, evidence_file_id, confidence_score, review_status")
      .eq("report_id", analysts.a.reportId!);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({
      indicator_type: "url",
      original_extraction_value: data![0].raw_value,
      normalized_value: sharedUrl,
      normalization_rule: "url_canonicalization_v1",
      extraction_method: "it-mock-model",
      extraction_model_id: "it-mock-model",
      evidence_file_id: analysts.a.evidenceId,
      confidence_score: 0.93,
      review_status: "pending",
    });
    const report = await analysts.a.client.from("scam_reports").select("extraction_status, matching_status").eq("id", analysts.a.reportId!).single();
    expect(report.data).toEqual({ extraction_status: "succeeded", matching_status: "succeeded" });
  }, 60_000);

  it("matching: a second Analyst's report sharing the indicator creates an exact_match relationship", async () => {
    await runReportExtraction(admin, analysts.b.reportId!, { getProvider: mockProvider(analysts.b.evidenceId!) });
    const { data, error } = await analysts.b.client
      .from("relationships")
      .select("relationship_type, shared_normalized_value, similarity_score, normalization_rule, review_status, report_a_id, report_b_id")
      .or(`report_a_id.eq.${analysts.b.reportId},report_b_id.eq.${analysts.b.reportId}`);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ relationship_type: "exact_match", shared_normalized_value: sharedUrl, similarity_score: 1, review_status: "active" });
    expect([data![0].report_a_id, data![0].report_b_id].sort()).toEqual([analysts.a.reportId, analysts.b.reportId].sort());
  }, 60_000);

  it("corroboration: independent evidence (different Analysts, files and hashes) upgrades both indicators", async () => {
    const { data } = await analysts.a.client
      .from("indicators")
      .select("report_id, corroboration_level")
      .in("report_id", [analysts.a.reportId!, analysts.b.reportId!]);
    expect(data!.map((i) => i.corroboration_level)).toEqual(["corroborated", "corroborated"]);
    const independence = await analysts.b.client.from("indicator_corroboration_evidence").select("is_independent, independence_failure_reason");
    expect(independence.error).toBeNull();
  });

  it("RLS: authenticated Analysts read shared intelligence but cannot write it or call privileged functions", async () => {
    const read = await analysts.b.client.from("indicators").select("id").eq("report_id", analysts.a.reportId!);
    expect(read.error).toBeNull();
    expect(read.data).toHaveLength(1);
    const update = await analysts.b.client.from("indicators").update({ corroboration_level: "human-reviewed" }).eq("report_id", analysts.b.reportId!).select("id");
    expect(update.error).not.toBeNull();
    const rpc = await analysts.a.client.rpc("recalculate_indicator_corroboration", { p_indicator_id: read.data![0].id });
    expect(rpc.error).not.toBeNull();
    const foreignEdit = await analysts.b.client.rpc("edit_indicator", { p_indicator_id: read.data![0].id, p_analyst_id: analysts.b.id, p_raw_value: "x" });
    expect(foreignEdit.error).not.toBeNull();
  });
});

// Makes the configuration state visible in the report; never counts as a pass when skipped.
describe("integration environment", () => {
  it.skipIf(!configured)(configured ? "targets the configured Supabase instance" : `not configured — ${SKIP_REASON}`, () => {
    expect(url).toMatch(/^https?:\/\//);
  });
});

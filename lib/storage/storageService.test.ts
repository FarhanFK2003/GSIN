import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin, type RpcHandler } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const {
  EVIDENCE_BUCKET,
  QUARANTINE_BUCKET,
  SIGNED_URL_TTL_SECONDS,
  authorizeEvidenceUploads,
  createEvidenceSignedUrl,
  finalizeEvidenceUpload,
  sha256Hex,
  recordTextExtraction,
  recoverTextExtraction,
  listPendingTextExtractions,
} = await import("./storageService");

const REPORT = "a4000000-0000-4000-8000-0000000000a4";
const ANALYST = "11111111-1111-4111-8111-111111111111";
const UPLOAD = "e4000000-0000-4000-8000-0000000000e4";
const LEASE = "f4000000-0000-4000-8000-0000000000f4";
const PATH = `${REPORT}/0b6f9d39-0000-4000-8000-000000000001.txt`;
const text = (s: string) => new TextEncoder().encode(s);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("sha256Hex", () => {
  it("matches the SHA-256 test vector and node's digest", () => {
    expect(sha256Hex(text("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const data = text("evidence");
    expect(sha256Hex(data)).toBe(createHash("sha256").update(data).digest("hex"));
  });
});

// ---------------------------------------------------------------------------------------
describe("authorizeEvidenceUploads (phase A)", () => {
  const manifest = (fileIndex: number, name: string) => ({
    fileIndex,
    declaredMime: "text/plain" as const,
    originalFilename: name,
    claimedSize: 12,
  });
  let n = 0;
  const reserveOk: RpcHandler = (args) => ({
    data: {
      reservation_id: `res-${++n}`,
      upload_path: `${args.p_report_id}/uuid-${n}.txt`,
      declared_mime: args.p_declared_mime,
    },
  });

  it("expires stale reservations, reserves with the server-side analyst id, and signs the quarantine path", async () => {
    n = 0;
    const admin = fakeAdmin({ rpc: { expire_evidence_uploads: () => ({ data: 0 }), reserve_evidence_upload: reserveOk } });
    const { grants, errors } = await authorizeEvidenceUploads(admin.client, REPORT, ANALYST, [manifest(0, "chat.txt")]);

    expect(errors).toEqual([]);
    expect(admin.rpcCalls("expire_evidence_uploads")).toEqual([{ p_report_id: REPORT, p_limit: 50 }]);
    expect(admin.rpcCalls("reserve_evidence_upload")).toEqual([
      {
        p_report_id: REPORT,
        p_analyst_id: ANALYST,
        p_original_filename: "chat.txt",
        p_declared_mime: "text/plain",
        p_claimed_size: 12,
      },
    ]);
    const signed = admin.storageCalls("createSignedUploadUrl");
    expect(signed).toEqual([{ kind: "createSignedUploadUrl", bucket: QUARANTINE_BUCKET, args: { path: `${REPORT}/uuid-1.txt`, opts: undefined } }]);
    // Only what the browser needs: no hashes, no evidence-bucket paths, no service credentials.
    expect(grants).toEqual([
      { fileIndex: 0, uploadId: "res-1", path: `${REPORT}/uuid-1.txt`, token: `token-for-${REPORT}/uuid-1.txt`, declaredMime: "text/plain" },
    ]);
  });

  it("reports capacity per file and keeps authorizing the others", async () => {
    n = 0;
    let call = 0;
    const admin = fakeAdmin({
      rpc: {
        expire_evidence_uploads: () => ({ data: 0 }),
        reserve_evidence_upload: (args) =>
          ++call === 2 ? { error: { message: "evidence_upload_capacity: a report can have at most 10" } } : reserveOk(args),
      },
    });
    const { grants, errors } = await authorizeEvidenceUploads(admin.client, REPORT, ANALYST, [
      manifest(0, "a.txt"),
      manifest(1, "b.txt"),
      manifest(2, "c.txt"),
    ]);
    expect(grants.map((g) => g.fileIndex)).toEqual([0, 2]);
    expect(errors).toEqual(["b.txt: this report already has the maximum of 10 evidence files (including uploads in progress)."]);
  });

  it("cancels the reservation when a signed upload URL cannot be issued", async () => {
    n = 0;
    const admin = fakeAdmin({
      rpc: {
        expire_evidence_uploads: () => ({ data: 0 }),
        reserve_evidence_upload: reserveOk,
        cancel_evidence_upload: () => ({ data: { status: "rejected" } }),
      },
      signedUploadUrl: () => ({ error: "storage unavailable" }),
    });
    const { grants, errors } = await authorizeEvidenceUploads(admin.client, REPORT, ANALYST, [manifest(0, "a.txt")]);
    expect(grants).toEqual([]);
    expect(errors[0]).toMatch(/could not be authorized/);
    expect(admin.rpcCalls("cancel_evidence_upload")).toEqual([{ p_reservation_id: "res-1", p_analyst_id: ANALYST }]);
  });
});

// ---------------------------------------------------------------------------------------
describe("finalizeEvidenceUpload (phase B)", () => {
  const claimed = (overrides: Record<string, unknown> = {}) => ({
    data: {
      outcome: "claimed",
      lease_id: LEASE,
      report_id: REPORT,
      upload_path: PATH,
      original_filename: "Victim chat.txt",
      declared_mime: "text/plain",
      claimed_size: 21,
      ...overrides,
    },
  });
  const BYTES = text("Telegram @NovaTrade\n!"); // 21 bytes

  function scenario(opts: {
    claim?: RpcHandler;
    bytes?: Uint8Array | { error: string };
    copyError?: string;
    finalize?: RpcHandler;
    reject?: RpcHandler;
    release?: RpcHandler;
  } = {}) {
    return fakeAdmin({
      rpc: {
        claim_evidence_upload: opts.claim ?? (() => claimed()),
        finalize_evidence_upload: opts.finalize ?? (() => ({ data: { evidence_file_id: "ev-1" } })),
        reject_evidence_upload: opts.reject ?? (() => ({ data: { status: "rejected" } })),
        release_evidence_upload: opts.release ?? (() => ({ data: { status: "pending" } })),
      },
      download: () => opts.bytes ?? BYTES,
      upload: () => opts.copyError ?? null,
    });
  }

  it("verifies the actual bytes, copies them with the detected type, finalizes, cleans quarantine and extracts", async () => {
    const admin = scenario();
    const result = await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST);

    expect(result).toEqual({ ok: true, evidenceFileId: "ev-1" });
    expect(admin.rpcCalls("claim_evidence_upload")).toEqual([{ p_reservation_id: UPLOAD, p_analyst_id: ANALYST }]);
    expect(admin.calls.map((c) => c.kind + (c.bucket ? `:${c.bucket}` : "") + (c.name ? `:${c.name}` : ""))).toEqual([
      "rpc:claim_evidence_upload",
      `download:${QUARANTINE_BUCKET}`,
      `upload:${EVIDENCE_BUCKET}`,
      "rpc:finalize_evidence_upload",
      `remove:${QUARANTINE_BUCKET}`,
      "update:evidence_files",
    ]);
    expect(admin.storageCalls("upload")[0].args).toEqual({ path: PATH, size: 21, opts: { contentType: "text/plain", upsert: false } });
    expect(admin.rpcCalls("finalize_evidence_upload")).toEqual([
      { p_reservation_id: UPLOAD, p_lease_id: LEASE, p_content_hash: sha256Hex(BYTES), p_size_bytes: 21, p_mime_type: "text/plain" },
    ]);
    expect(admin.updates).toEqual([
      { id: "ev-1", values: { extraction_status: "succeeded", extraction_error: null, extracted_text: "Telegram @NovaTrade\n!" } },
    ]);
  });

  it.each([
    ["finalized", { outcome: "finalized", evidence_file_id: "ev-9" }, { ok: true, evidenceFileId: "ev-9" }],
    ["in_progress", { outcome: "in_progress" }, { ok: false, retryable: true, error: "The file is still being verified." }],
    ["expired", { outcome: "expired" }, { ok: false, retryable: false, error: "This upload authorization expired. Add the file again." }],
    ["rejected", { outcome: "rejected" }, { ok: false, retryable: false, error: "This upload was rejected. Add the file again." }],
    ["not_found (other analyst's upload)", { outcome: "not_found" }, { ok: false, retryable: false, error: "Upload not found." }],
  ])("claim outcome %s touches no storage", async (_label, data, expected) => {
    const admin = scenario({ claim: () => ({ data }) });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toEqual(expected);
    expect(admin.calls.filter((c) => c.kind !== "rpc")).toEqual([]);
  });

  it("releases the lease when the object has not been uploaded yet (retryable)", async () => {
    const admin = scenario({ bytes: { error: "Object not found" } });
    const result = await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST);
    expect(result).toMatchObject({ ok: false, retryable: true });
    expect(admin.rpcCalls("release_evidence_upload")).toEqual([{ p_reservation_id: UPLOAD, p_lease_id: LEASE }]);
    expect(admin.storageCalls("remove")).toEqual([]);
  });

  it("reports expiry when release finds the reservation expired", async () => {
    const admin = scenario({ bytes: { error: "Object not found" }, release: () => ({ data: { status: "expired" } }) });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toMatchObject({ ok: false, retryable: false });
  });

  it.each([
    ["size mismatch", { bytes: text("short") }, "size_mismatch", /declared size/],
    ["MIME spoof: PNG bytes declared as text", { bytes: PNG, claim: () => claimed({ claimed_size: PNG.length }) }, "invalid_content", /do not match its declared type/],
    ["MIME spoof: text declared as PNG", { claim: () => claimed({ declared_mime: "image/png", original_filename: "shot.png" }) }, "invalid_content", /do not match its declared type/],
    ["executable bytes", { bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0, 0xb8, 0, 0, 0, 0]) }, "invalid_content", /unsupported file type/],
  ])("rejects %s, deletes both objects and never writes evidence", async (_label, opts, reason, message) => {
    const admin = scenario(opts as Parameters<typeof scenario>[0]);
    const result = await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST);
    expect(result).toMatchObject({ ok: false, retryable: false, error: expect.stringMatching(message) });
    expect(admin.rpcCalls("reject_evidence_upload")).toEqual([{ p_reservation_id: UPLOAD, p_lease_id: LEASE, p_reason: reason }]);
    expect(admin.storageCalls("upload")).toEqual([]);
    expect(admin.rpcCalls("finalize_evidence_upload")).toEqual([]);
    expect(admin.storageCalls("remove").map((c) => c.bucket)).toEqual([QUARANTINE_BUCKET, EVIDENCE_BUCKET]);
  });

  it("rejects and cleans up when the verified copy cannot be written", async () => {
    const admin = scenario({ copyError: "storage down" });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toMatchObject({ ok: false });
    expect(admin.rpcCalls("reject_evidence_upload")[0].p_reason).toBe("storage_failure");
    expect(admin.rpcCalls("finalize_evidence_upload")).toEqual([]);
  });

  it("explains the ten-file trigger and deletes the copied object", async () => {
    const admin = scenario({ finalize: () => ({ error: { message: "evidence_file_limit: a report can have at most 10 evidence files" } }) });
    const result = await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST);
    expect(result).toMatchObject({ ok: false, error: "Victim chat.txt: this report already has the maximum of 10 evidence files." });
    expect(admin.rpcCalls("reject_evidence_upload")[0].p_reason).toBe("evidence_file_limit");
    expect(admin.storageCalls("remove").map((c) => c.bucket)).toEqual([QUARANTINE_BUCKET, EVIDENCE_BUCKET]);
  });

  it("never deletes evidence when the finalize response was lost but it committed — and still extracts", async () => {
    const admin = scenario({
      finalize: () => ({ error: { message: "fetch failed" } }),
      reject: () => ({ data: { status: "finalized", evidence_file_id: "ev-committed" } }),
    });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toEqual({ ok: true, evidenceFileId: "ev-committed" });
    expect(admin.storageCalls("remove").map((c) => c.bucket)).toEqual([QUARANTINE_BUCKET]); // evidence kept
    expect(admin.updates).toEqual([
      { id: "ev-committed", values: { extraction_status: "succeeded", extraction_error: null, extracted_text: "Telegram @NovaTrade\n!" } },
    ]);
  });

  it("deletes nothing when the reject call itself fails (cleanup job decides later)", async () => {
    const admin = scenario({ copyError: "storage down", reject: () => ({ error: { message: "db unreachable" } }) });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toMatchObject({ ok: false });
    expect(admin.storageCalls("remove")).toEqual([]);
  });

  it("records a failed PDF extraction on accepted evidence", async () => {
    const pdf = text("%PDF-1.4\ngarbage");
    const admin = scenario({ bytes: pdf, claim: () => claimed({ declared_mime: "application/pdf", original_filename: "s.pdf", claimed_size: pdf.length }) });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toEqual({ ok: true, evidenceFileId: "ev-1" });
    expect(admin.updates[0].values).toEqual({ extraction_status: "failed", extraction_error: "The PDF could not be read.", extracted_text: null });
  });

  it("leaves accepted images pending for the Task 5 image extractor", async () => {
    const admin = scenario({ bytes: PNG, claim: () => claimed({ declared_mime: "image/png", original_filename: "s.png", claimed_size: PNG.length }) });
    expect(await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST)).toEqual({ ok: true, evidenceFileId: "ev-1" });
    expect(admin.storageCalls("upload")[0].args).toMatchObject({ opts: { contentType: "image/png", upsert: false } });
    expect(admin.updates).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
describe("createEvidenceSignedUrl", () => {
  it("signs accepted evidence in the evidence bucket for exactly 60 seconds", async () => {
    const admin = fakeAdmin();
    const result = await createEvidenceSignedUrl(admin.client, PATH);
    expect(SIGNED_URL_TTL_SECONDS).toBe(60);
    expect(admin.storageCalls("createSignedUrl")).toEqual([
      { kind: "createSignedUrl", bucket: EVIDENCE_BUCKET, args: { path: PATH, expiresIn: 60 } },
    ]);
    expect(result).toMatchObject({ ok: true, expiresInSeconds: 60 });
  });

  it("returns a generic error when signing fails", async () => {
    const admin = fakeAdmin({ signedUrl: () => ({ error: "Object not found" }) });
    expect(await createEvidenceSignedUrl(admin.client, "missing")).toEqual({
      ok: false,
      error: "The evidence file could not be opened. Please try again.",
    });
  });
});

// ---------------------------------------------------------------------------------------
describe("text-extraction recovery", () => {
  it("records extraction with a conditional update (only while still pending)", async () => {
    const admin = fakeAdmin();
    expect(await recordTextExtraction(admin.client, "ev-1", text("hello"), "text/plain")).toBe("succeeded");
    expect(admin.calls[0].args).toEqual({
      values: { extraction_status: "succeeded", extraction_error: null, extracted_text: "hello" },
      id: "ev-1",
      filters: [["id", "ev-1"], ["extraction_status", "pending"]],
    });
  });

  it("leaves images pending and writes nothing", async () => {
    const admin = fakeAdmin();
    expect(await recordTextExtraction(admin.client, "ev-1", PNG, "image/png")).toBe("pending");
    expect(admin.calls).toEqual([]);
  });

  it("recovers from the accepted copy after verifying its SHA-256", async () => {
    const bytes = text("Telegram @NovaTrade");
    const admin = fakeAdmin({ download: () => bytes });
    const row = { id: "ev-2", storage_path: PATH, mime_type: "text/plain", content_hash: sha256Hex(bytes) };
    expect(await recoverTextExtraction(admin.client, row)).toBe("succeeded");
    expect(admin.storageCalls("download")[0].bucket).toBe(EVIDENCE_BUCKET);
  });

  it.each([
    ["hash mismatch", { download: () => text("tampered") }, "The stored evidence file does not match its recorded hash."],
    ["missing object", { download: () => ({ error: "Object not found" }) }, "The stored evidence file is missing."],
  ])("records %s as a failure (never extracts unverified bytes)", async (_label, opts, message) => {
    const admin = fakeAdmin(opts);
    const row = { id: "ev-3", storage_path: PATH, mime_type: "text/plain", content_hash: sha256Hex(text("original")) };
    expect(await recoverTextExtraction(admin.client, row)).toBe("failed");
    expect(admin.updates).toEqual([{ id: "ev-3", values: { extraction_status: "failed", extraction_error: message, extracted_text: null } }]);
  });

  it("leaves the row pending on a transient download error", async () => {
    const admin = fakeAdmin({ download: () => ({ error: "fetch failed" }) });
    const row = { id: "ev-4", storage_path: PATH, mime_type: "text/plain", content_hash: "a".repeat(64) };
    expect(await recoverTextExtraction(admin.client, row)).toBe("error");
    expect(admin.updates).toEqual([]);
  });

  it("lists only stale pending text/PDF evidence, oldest first, bounded", async () => {
    const admin = fakeAdmin({ select: () => ({ data: [] }) });
    await listPendingTextExtractions(admin.client, { limit: 5, olderThan: new Date("2026-12-02T00:00:00Z") });
    expect(admin.calls[0].args).toEqual({
      columns: "id, storage_path, mime_type, content_hash",
      filters: [
        ["eq", "extraction_status", "pending"],
        ["in", "extraction_path", ["direct_text", "pdf_text_layer"]],
        ["lt", "uploaded_at", "2026-12-02T00:00:00.000Z"],
      ],
      limit: 5,
    });
  });
});

describe("finalization with the Task 5 image extractor", () => {
  it("transcribes an accepted image once and stores the derived text", async () => {
    const admin = fakeAdmin({
      rpc: {
        claim_evidence_upload: () => ({
          data: {
            outcome: "claimed",
            lease_id: LEASE,
            report_id: REPORT,
            upload_path: `${REPORT}/img.png`,
            original_filename: "shot.png",
            declared_mime: "image/png",
            claimed_size: PNG.length,
          },
        }),
        finalize_evidence_upload: () => ({ data: { evidence_file_id: "ev-img" } }),
      },
      download: () => PNG,
    });
    const extractTextFromImage = vi.fn(async () => "Telegram @NovaTradeCapital");
    const result = await finalizeEvidenceUpload(admin.client, UPLOAD, ANALYST, { imageExtractor: { extractTextFromImage } });

    expect(result).toEqual({ ok: true, evidenceFileId: "ev-img" });
    expect(extractTextFromImage).toHaveBeenCalledTimes(1);
    expect(admin.updates).toEqual([
      { id: "ev-img", values: { extraction_status: "succeeded", extraction_error: null, extracted_text: "Telegram @NovaTradeCapital" } },
    ]);
  });
});

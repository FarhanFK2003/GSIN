import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const ANALYST = "11111111-1111-4111-8111-111111111111";
const REPORT_ID = "a4000000-0000-4000-8000-0000000000a4";
const EVIDENCE_ID = "e4000000-0000-4000-8000-0000000000e4";
const UPLOAD_ID = "d4000000-0000-4000-8000-0000000000d4";

const state = {
  user: { id: ANALYST } as { id: string } | null,
  storagePath: `${REPORT_ID}/5b0a1c2d-0000-4000-8000-000000000001.pdf` as string | null,
  reportOwner: ANALYST,
  lookups: [] as string[],
  evidenceRow: null as Record<string, unknown> | null,
  admin: null as ReturnType<typeof fakeAdmin> | null,
  adminCreated: 0,
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: (table: string) => ({
      select: () => ({
        eq: (_col: string, id: string) => ({
          maybeSingle: async () => {
            state.lookups.push(`${table}:${id}`);
            if (table === "evidence_files") {
              if (state.evidenceRow) return { data: state.evidenceRow, error: null };
              return { data: state.storagePath ? { storage_path: state.storagePath } : null, error: null };
            }
            return { data: { analyst_id: state.reportOwner }, error: null };
          },
        }),
      }),
    }),
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    state.adminCreated++;
    return state.admin!.client;
  }),
}));

const {
  authorizeEvidenceUploads,
  cancelEvidenceUpload,
  finalizeEvidenceUpload,
  getEvidenceSignedUrl,
  retryEvidenceTextExtraction,
} = await import("./actions");

beforeEach(() => {
  Object.assign(state, {
    user: { id: ANALYST },
    storagePath: `${REPORT_ID}/5b0a1c2d-0000-4000-8000-000000000001.pdf`,
    reportOwner: ANALYST,
    lookups: [],
    evidenceRow: null,
    adminCreated: 0,
    admin: fakeAdmin({
      rpc: {
        expire_evidence_uploads: () => ({ data: 0 }),
        reserve_evidence_upload: (args) => ({
          data: { reservation_id: UPLOAD_ID, upload_path: `${args.p_report_id}/u.png`, declared_mime: args.p_declared_mime },
        }),
        claim_evidence_upload: () => ({ data: { outcome: "finalized", evidence_file_id: EVIDENCE_ID } }),
        cancel_evidence_upload: () => ({ data: { status: "rejected" } }),
      },
    }),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("getEvidenceSignedUrl", () => {
  it("signs only the RLS-visible evidence_files path, in the evidence bucket, for 60 seconds", async () => {
    const result = await getEvidenceSignedUrl(EVIDENCE_ID);
    expect(state.lookups).toEqual([`evidence_files:${EVIDENCE_ID}`]);
    expect(state.admin!.storageCalls("createSignedUrl")).toEqual([
      { kind: "createSignedUrl", bucket: "evidence", args: { path: state.storagePath, expiresIn: 60 } },
    ]);
    expect(result).toMatchObject({ ok: true, expiresInSeconds: 60 });
  });

  it("requires an authenticated analyst (no admin client otherwise)", async () => {
    state.user = null;
    expect(await getEvidenceSignedUrl(EVIDENCE_ID)).toEqual({ ok: false, error: "Your session has expired. Sign in again." });
    expect(state.adminCreated).toBe(0);
  });

  it.each([
    ["a storage path", `${REPORT_ID}/x.pdf`],
    ["a traversal attempt", "../../evidence-uploads/secret"],
    ["a non-string", { id: EVIDENCE_ID }],
  ])("rejects %s instead of an evidence id", async (_label, input) => {
    expect(await getEvidenceSignedUrl(input)).toEqual({ ok: false, error: "Invalid evidence reference." });
    expect(state.lookups).toHaveLength(0);
  });

  it("never signs an object without an evidence_files row (e.g. an unfinalized copy)", async () => {
    state.storagePath = null;
    expect(await getEvidenceSignedUrl(EVIDENCE_ID)).toEqual({ ok: false, error: "Evidence file not found." });
    expect(state.adminCreated).toBe(0);
  });
});

describe("authorizeEvidenceUploads (Add evidence)", () => {
  const png = [{ name: "shot.png", type: "image/png", size: 2048 }];

  it("issues a quarantine upload grant to the report owner", async () => {
    const result = await authorizeEvidenceUploads(REPORT_ID, png);
    expect(result).toEqual({
      ok: true,
      uploads: [{ fileIndex: 0, uploadId: UPLOAD_ID, path: `${REPORT_ID}/u.png`, token: `token-for-${REPORT_ID}/u.png`, declaredMime: "image/png" }],
      fileErrors: [],
    });
    expect(state.admin!.storageCalls("createSignedUploadUrl")[0].bucket).toBe("evidence-uploads");
  });

  it("refuses non-owners before any service-role use", async () => {
    state.reportOwner = "22222222-2222-4222-8222-222222222222";
    expect(await authorizeEvidenceUploads(REPORT_ID, png)).toEqual({
      ok: true,
      uploads: [],
      fileErrors: ["shot.png: Only the report author can add evidence."],
    });
    expect(state.adminCreated).toBe(0);
  });

  it("refuses unauthenticated callers", async () => {
    state.user = null;
    const result = await authorizeEvidenceUploads(REPORT_ID, png);
    expect(result).toMatchObject({ ok: true, uploads: [], fileErrors: [expect.stringMatching(/session has expired/)] });
    expect(state.adminCreated).toBe(0);
  });

  it.each([
    ["bad report id", "not-a-uuid", png, "Invalid report reference."],
    ["no files", REPORT_ID, [], "Select between 1 and 10 files."],
    ["too many files", REPORT_ID, Array.from({ length: 11 }, () => png[0]), "Select between 1 and 10 files."],
    ["non-array", REPORT_ID, "x", "Select between 1 and 10 files."],
  ])("validates input: %s", async (_label, reportId, manifests, error) => {
    expect(await authorizeEvidenceUploads(reportId, manifests)).toEqual({ ok: false, error });
    expect(state.adminCreated).toBe(0);
  });

  it("rejects invalid claims before reserving", async () => {
    const result = await authorizeEvidenceUploads(REPORT_ID, [{ name: "page.html", type: "text/html", size: 10 }]);
    expect(result).toMatchObject({ ok: false, fileErrors: [expect.stringMatching(/unsupported file type/)] });
    expect(state.adminCreated).toBe(0);
  });
});

describe("finalizeEvidenceUpload / cancelEvidenceUpload", () => {
  it("finalizes with the getUser() analyst id (ownership enforced by the claim function)", async () => {
    expect(await finalizeEvidenceUpload(UPLOAD_ID)).toEqual({ ok: true, evidenceFileId: EVIDENCE_ID });
    expect(state.admin!.rpcCalls("claim_evidence_upload")).toEqual([{ p_reservation_id: UPLOAD_ID, p_analyst_id: ANALYST }]);
  });

  it("requires a valid upload id and an authenticated analyst", async () => {
    expect(await finalizeEvidenceUpload("../x")).toEqual({ ok: false, retryable: false, error: "Invalid upload reference." });
    state.user = null;
    expect(await finalizeEvidenceUpload(UPLOAD_ID)).toMatchObject({ ok: false, retryable: false });
    expect(state.adminCreated).toBe(0);
  });

  it("cancels only with the caller's analyst id", async () => {
    await cancelEvidenceUpload(UPLOAD_ID);
    expect(state.admin!.rpcCalls("cancel_evidence_upload")).toEqual([{ p_reservation_id: UPLOAD_ID, p_analyst_id: ANALYST }]);
    await cancelEvidenceUpload("not-a-uuid");
    expect(state.admin!.rpcCalls("cancel_evidence_upload")).toHaveLength(1);
  });
});

describe("retryEvidenceTextExtraction (owner recovery)", () => {
  const bytes = new TextEncoder().encode("Telegram @NovaTrade");
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: EVIDENCE_ID,
    report_id: REPORT_ID,
    storage_path: `${REPORT_ID}/x.txt`,
    mime_type: "text/plain",
    content_hash: createHash("sha256").update(bytes).digest("hex"),
    extraction_status: "pending",
    extraction_path: "direct_text",
    ...overrides,
  });

  beforeEach(() => {
    state.admin = fakeAdmin({ download: () => bytes });
  });

  it("re-runs extraction for the owner's pending text evidence (idempotent conditional update)", async () => {
    state.evidenceRow = row();
    expect(await retryEvidenceTextExtraction(EVIDENCE_ID)).toEqual({ ok: true, status: "succeeded" });
    expect(state.lookups).toEqual([`evidence_files:${EVIDENCE_ID}`, `scam_reports:${REPORT_ID}`]);
    expect(state.admin!.calls.find((c) => c.kind === "update")!.args).toMatchObject({
      filters: [["id", EVIDENCE_ID], ["extraction_status", "pending"]],
    });
  });

  it.each([
    ["another analyst's report", () => {
      state.evidenceRow = row();
      state.reportOwner = "22222222-2222-4222-8222-222222222222";
    }],
    ["already extracted", () => {
      state.evidenceRow = row({ extraction_status: "succeeded" });
    }],
    ["image awaiting the AI provider", () => {
      state.evidenceRow = row({ extraction_path: "vlm_image", mime_type: "image/png" });
    }],
  ])("does nothing for %s (no service-role use)", async (_label, arrange) => {
    arrange();
    expect(await retryEvidenceTextExtraction(EVIDENCE_ID)).toEqual({ ok: false, error: "Nothing to retry for this file." });
    expect(state.adminCreated).toBe(0);
  });

  it("requires a valid id and an authenticated analyst", async () => {
    expect(await retryEvidenceTextExtraction("x")).toEqual({ ok: false, error: "Invalid evidence reference." });
    state.user = null;
    expect(await retryEvidenceTextExtraction(EVIDENCE_ID)).toEqual({ ok: false, error: "Your session has expired. Sign in again." });
  });
});

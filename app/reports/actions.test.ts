import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const ANALYST = { id: "11111111-1111-4111-8111-111111111111", email: "a1@example.test" };
const OTHER = "22222222-2222-4222-8222-222222222222";
const REPORT_ID = "a4000000-0000-4000-8000-0000000000a4";

const state = {
  user: ANALYST as typeof ANALYST | null,
  reportOwner: ANALYST.id,
  reportInsertError: null as string | null,
  log: [] as string[],
  reportInserts: [] as Record<string, unknown>[],
  admin: null as ReturnType<typeof fakeAdmin> | null,
  adminCreated: 0,
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getUser: async () => {
        state.log.push("getUser");
        return { data: { user: state.user }, error: null };
      },
    },
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            state.log.push(`insert ${table} (RLS client)`);
            state.reportInserts.push(row);
            return state.reportInsertError
              ? { data: null, error: { message: state.reportInsertError } }
              : { data: { id: REPORT_ID }, error: null };
          },
        }),
      }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            state.log.push(`authorize via ${table}`);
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
    state.log.push("admin client");
    return state.admin!.client;
  }),
}));

const { createReport } = await import("./actions");

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
const valid = { title: "NovaTrade Capital", description: "Cold call promising 40% returns.", manualUrls: "", manualPhones: "" };
const manifests = (...m: { name: string; type: string; size: number }[]) => JSON.stringify(m);

beforeEach(() => {
  let n = 0;
  Object.assign(state, {
    user: ANALYST,
    reportOwner: ANALYST.id,
    reportInsertError: null,
    log: [],
    reportInserts: [],
    adminCreated: 0,
    admin: fakeAdmin({
      rpc: {
        expire_evidence_uploads: () => ({ data: 0 }),
        reserve_evidence_upload: (args) => ({
          data: { reservation_id: `res-${++n}`, upload_path: `${args.p_report_id}/u${n}.txt`, declared_mime: args.p_declared_mime },
        }),
      },
    }),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("createReport", () => {
  it("rejects unauthenticated callers before touching any data", async () => {
    state.user = null;
    expect(await createReport(form(valid))).toEqual({ status: "error", formError: expect.stringMatching(/session has expired/) });
    expect(state.reportInserts).toHaveLength(0);
    expect(state.adminCreated).toBe(0);
  });

  it("refuses file bytes in the request (they must go directly to Storage)", async () => {
    const fd = form(valid);
    fd.append("evidence", new File(["bytes"], "a.txt", { type: "text/plain" }));
    expect(await createReport(fd)).toEqual({
      status: "error",
      formError: "Files must be uploaded directly, not with the form.",
    });
    expect(state.reportInserts).toHaveLength(0);
  });

  it("creates a text-only report as the authenticated analyst without any service-role use", async () => {
    const result = await createReport(form({ ...valid, manualUrls: "https://novatrade-capital.com/invest", manualPhones: "+1 555 0147" }));
    expect(result).toEqual({ status: "created", reportId: REPORT_ID, uploads: [], fileErrors: [] });
    expect(state.reportInserts).toEqual([
      {
        analyst_id: ANALYST.id,
        title: valid.title,
        description: valid.description,
        manual_urls: ["https://novatrade-capital.com/invest"],
        manual_phones: ["+1 555 0147"],
      },
    ]);
    expect(state.adminCreated).toBe(0);
  });

  it("authorizes uploads via the service role only after re-authentication and owner check", async () => {
    const result = await createReport(
      form({ ...valid, analyst_id: OTHER, evidenceManifests: manifests({ name: "chat.txt", type: "text/plain", size: 21 }) }),
    );
    expect(result).toEqual({
      status: "created",
      reportId: REPORT_ID,
      uploads: [{ fileIndex: 0, uploadId: "res-1", path: `${REPORT_ID}/u1.txt`, token: `token-for-${REPORT_ID}/u1.txt`, declaredMime: "text/plain" }],
      fileErrors: [],
    });
    expect(state.log).toEqual(["getUser", "insert scam_reports (RLS client)", "getUser", "authorize via scam_reports", "admin client"]);
    expect(state.reportInserts[0].analyst_id).toBe(ANALYST.id); // spoofed form field ignored
    expect(state.admin!.rpcCalls("reserve_evidence_upload")[0]).toMatchObject({ p_analyst_id: ANALYST.id, p_claimed_size: 21 });
  });

  it("returns field-identifying validation errors and stores nothing", async () => {
    expect(await createReport(form({ ...valid, description: "   " }))).toEqual({
      status: "error",
      fieldErrors: { description: "Description is required." },
      fileErrors: [],
    });
    expect(state.reportInserts).toHaveLength(0);
  });

  it("rejects more than 10 files before creating the report", async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, type: "text/plain", size: 1 }));
    expect(await createReport(form({ ...valid, evidenceManifests: JSON.stringify(eleven) }))).toMatchObject({
      status: "error",
      fieldErrors: { evidence: "Attach at most 10 files." },
    });
    expect(state.reportInserts).toHaveLength(0);
  });

  it("rejects invalid file claims before creating the report", async () => {
    const result = await createReport(
      form({
        ...valid,
        evidenceManifests: manifests(
          { name: "ok.txt", type: "text/plain", size: 5 },
          { name: "invoice.exe", type: "application/x-msdownload", size: 5 },
          { name: "huge.pdf", type: "application/pdf", size: 10 * 1024 * 1024 + 1 },
        ),
      }),
    );
    expect(result).toMatchObject({
      status: "error",
      fileErrors: [
        "invoice.exe: unsupported file type. Allowed: PNG, JPEG, GIF, PDF, TXT, CSV.",
        "huge.pdf: files must be 10 MB or smaller.",
      ],
    });
    expect(state.reportInserts).toHaveLength(0);
    expect(state.adminCreated).toBe(0);
  });

  it("rejects malformed manifest payloads", async () => {
    expect(await createReport(form({ ...valid, evidenceManifests: "{not json" }))).toMatchObject({
      status: "error",
      fieldErrors: { evidence: expect.stringMatching(/could not be read/) },
    });
  });

  it("returns per-file authorization errors without failing the report", async () => {
    state.reportOwner = OTHER; // e.g. ownership changed between insert and authorization
    const result = await createReport(form({ ...valid, evidenceManifests: manifests({ name: "a.txt", type: "text/plain", size: 1 }) }));
    expect(result).toEqual({
      status: "created",
      reportId: REPORT_ID,
      uploads: [],
      fileErrors: ["a.txt: Only the report author can add evidence."],
    });
    expect(state.adminCreated).toBe(0);
  });

  it("reports a generic error if the report insert fails", async () => {
    state.reportInsertError = "new row violates row-level security policy";
    expect(await createReport(form(valid))).toEqual({
      status: "error",
      formError: "The report could not be saved. Please try again.",
    });
  });
});

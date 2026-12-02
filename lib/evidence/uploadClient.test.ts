import { describe, expect, it, vi } from "vitest";

// The real deps import Server Actions and the browser client; tests inject fakes.
vi.mock("@/app/evidence/actions", () => ({ cancelEvidenceUpload: vi.fn(), finalizeEvidenceUpload: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ createSupabaseBrowserClient: vi.fn() }));

const { uploadAndFinalize } = await import("./uploadClient");
import type { FinalizeUploadResult, UploadGrant } from "./uploadTypes";
import type { UploadDeps } from "./uploadClient";

const grant = (fileIndex: number): UploadGrant => ({
  fileIndex,
  uploadId: `up-${fileIndex}`,
  path: `r/${fileIndex}.txt`,
  token: `t-${fileIndex}`,
  declaredMime: "text/plain",
});
const file = (name: string) => new File(["x"], name, { type: "text/plain" });

function deps(overrides: Partial<UploadDeps> = {}) {
  const d: UploadDeps & { log: string[] } = {
    log: [],
    uploadToSignedUrl: vi.fn(async (g: UploadGrant) => {
      d.log.push(`upload ${g.uploadId} with ${g.token} as ${g.declaredMime}`);
      return { error: null };
    }),
    finalize: vi.fn(async (id: string): Promise<FinalizeUploadResult> => {
      d.log.push(`finalize ${id}`);
      return { ok: true, evidenceFileId: `ev-${id}` };
    }),
    cancel: vi.fn(async (id: string) => {
      d.log.push(`cancel ${id}`);
    }),
    sleep: vi.fn(async () => {}),
    ...overrides,
  };
  return d;
}

describe("uploadAndFinalize", () => {
  it("uploads directly with the grant, then finalizes by upload id only", async () => {
    const d = deps();
    const statuses: string[] = [];
    const outcomes = await uploadAndFinalize([file("a.txt")], [grant(0)], {
      deps: d,
      onStatus: (_i, s) => statuses.push(s),
    });
    expect(outcomes).toEqual([{ fileIndex: 0, ok: true }]);
    expect(d.log).toEqual(["upload up-0 with t-0 as text/plain", "finalize up-0"]);
    expect(statuses).toEqual(["uploading", "verifying", "done"]);
  });

  it("does not treat a successful browser upload as acceptance", async () => {
    const d = deps({
      finalize: vi.fn(async (): Promise<FinalizeUploadResult> => ({ ok: false, retryable: false, error: "a.txt: rejected" })),
    });
    expect(await uploadAndFinalize([file("a.txt")], [grant(0)], { deps: d })).toEqual([
      { fileIndex: 0, ok: false, error: "a.txt: rejected" },
    ]);
  });

  it("cancels the reservation when the direct upload fails", async () => {
    const d = deps({ uploadToSignedUrl: vi.fn(async () => ({ error: "The token has expired" })) });
    const [outcome] = await uploadAndFinalize([file("a.txt")], [grant(0)], { deps: d });
    expect(outcome).toMatchObject({ ok: false, error: "a.txt: the upload failed. Please try again." });
    expect(d.cancel).toHaveBeenCalledWith("up-0");
    expect(d.finalize).not.toHaveBeenCalled();
  });

  it("retries retryable finalization with backoff, then succeeds", async () => {
    let n = 0;
    const d = deps({
      finalize: vi.fn(async (): Promise<FinalizeUploadResult> =>
        ++n < 3 ? { ok: false, retryable: true, error: "still verifying" } : { ok: true, evidenceFileId: "ev" },
      ),
    });
    expect(await uploadAndFinalize([file("a.txt")], [grant(0)], { deps: d })).toEqual([{ fileIndex: 0, ok: true }]);
    expect(d.finalize).toHaveBeenCalledTimes(3);
    expect(vi.mocked(d.sleep).mock.calls).toEqual([[1000], [2000]]);
  });

  it("gives up after the retry budget", async () => {
    const d = deps({ finalize: vi.fn(async (): Promise<FinalizeUploadResult> => ({ ok: false, retryable: true, error: "busy" })) });
    const [outcome] = await uploadAndFinalize([file("a.txt")], [grant(0)], { deps: d });
    expect(outcome).toEqual({ fileIndex: 0, ok: false, error: "busy" });
    expect(d.finalize).toHaveBeenCalledTimes(4);
  });

  it("limits concurrency and returns outcomes in file order", async () => {
    let active = 0;
    let peak = 0;
    const d = deps({
      uploadToSignedUrl: vi.fn(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return { error: null };
      }),
    });
    const files = Array.from({ length: 7 }, (_, i) => file(`f${i}.txt`));
    const outcomes = await uploadAndFinalize(files, files.map((_, i) => grant(i)).reverse(), { deps: d, concurrency: 3 });
    expect(peak).toBeLessThanOrEqual(3);
    expect(outcomes.map((o) => o.fileIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAdmin, type FakeAdminOptions } from "@/test-utils/fakeAdmin";

vi.mock("server-only", () => ({}));

const { runEvidenceCleanup } = await import("./evidenceCleanup");

const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(3, "0")}`);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A tiny in-memory "storage + cursor table" shared across cleanup runs. */
function world(initial: { quarantine?: string[]; evidence?: string[]; cursors?: Record<string, string> } = {}) {
  const objects: Record<string, Set<string>> = {
    "evidence-uploads": new Set(initial.quarantine ?? []),
    evidence: new Set(initial.evidence ?? []),
  };
  const cursors = new Map<string, string>(Object.entries(initial.cursors ?? {}));
  const lister = (bucket: string) => (args: Record<string, unknown>) => {
    const after = args.p_after as string | null;
    const before = args.p_before as string | null;
    return {
      data: [...objects[bucket]]
        .sort()
        .filter((n) => (after === null || n > after) && (before === null || n < before))
        .slice(0, args.p_limit as number),
    };
  };
  const options = (extra: Partial<FakeAdminOptions> = {}): FakeAdminOptions => ({
    ...extra,
    rpc: {
      expire_evidence_uploads: () => ({ data: 0 }),
      list_quarantine_garbage: lister("evidence-uploads"),
      list_evidence_orphans: lister("evidence"),
      get_cleanup_cursor: (a) => ({ data: cursors.get(a.p_bucket as string) ?? null }),
      set_cleanup_cursor: (a) => {
        cursors.set(a.p_bucket as string, a.p_last_name as string);
        return { data: null };
      },
      ...extra.rpc,
    },
    remove:
      extra.remove ??
      ((bucket, paths) => {
        paths.forEach((p) => objects[bucket].delete(p));
        return null;
      }),
  });
  return { objects, cursors, options };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("runEvidenceCleanup — sweeping", () => {
  it("expires in batches, then sweeps both buckets and persists the cursor per page", async () => {
    let expireCalls = 0;
    const w = world({ quarantine: names("q", 5), evidence: names("e", 3) });
    const admin = fakeAdmin(w.options({ rpc: { expire_evidence_uploads: () => ({ data: ++expireCalls === 1 ? 2 : 1 }) } }));

    const summary = await runEvidenceCleanup(admin.client, { pageSize: 2, expireBatch: 2 });

    expect(admin.rpcCalls("expire_evidence_uploads")).toEqual([
      { p_report_id: null, p_limit: 2 },
      { p_report_id: null, p_limit: 2 },
    ]);
    expect(summary).toEqual({
      expired: 3,
      quarantineDeleted: 5,
      orphansDeleted: 3,
      extractionsRecovered: 0,
      failures: 0,
      budgetExhausted: false,
    });
    expect(w.objects["evidence-uploads"].size + w.objects.evidence.size).toBe(0);
    expect(admin.rpcCalls("set_cleanup_cursor").filter((a) => a.p_bucket === "evidence-uploads").map((a) => a.p_last_name))
      .toEqual(["q001", "q003", "q004"]);
  });

  it("resumes from the stored cursor and wraps around to cover the beginning", async () => {
    const w = world({ quarantine: names("q", 5), cursors: { "evidence-uploads": "q002" } });
    const admin = fakeAdmin(w.options());
    await runEvidenceCleanup(admin.client, { pageSize: 10 });

    expect(admin.rpcCalls("list_quarantine_garbage").map((a) => [a.p_after, a.p_before])).toEqual([
      ["q002", null], // (cursor, end]
      [null, "q002"], // [start, cursor)
    ]);
    // q002 itself was before the cursor's exclusive bound on window 1 and is reached by window 2.
    expect([...w.objects["evidence-uploads"]]).toEqual(["q002"]);
    // The next run starts from the new cursor and covers it.
    await runEvidenceCleanup(fakeAdmin(w.options()).client, { pageSize: 10 });
    expect(w.objects["evidence-uploads"].size).toBe(0);
  });

  it("never starves later objects: budget-limited runs make deterministic progress, even with a failing batch", async () => {
    const w = world({ quarantine: names("q", 9) });
    let t = 0;
    const runs: number[] = [];
    // Budget allows ~1 listing page per run; q001 always fails to delete.
    const opts = w.options({
      remove: (bucket, paths) => {
        if (paths.includes("q001")) return "storage timeout";
        paths.forEach((p) => w.objects[bucket].delete(p));
        return null;
      },
      rpc: {
        list_quarantine_garbage: (a) => {
          t += 100;
          const after = a.p_after as string | null;
          const before = a.p_before as string | null;
          return {
            data: [...w.objects["evidence-uploads"]]
              .sort()
              .filter((n) => (after === null || n > after) && (before === null || n < before))
              .slice(0, a.p_limit as number),
          };
        },
      },
    });
    let failingAttempts = 0;
    for (let run = 0; run < 6; run++) {
      const admin = fakeAdmin(opts);
      const summary = await runEvidenceCleanup(admin.client, { pageSize: 3, budgetMs: 150, now: () => t });
      runs.push(summary.quarantineDeleted);
      failingAttempts += admin
        .storageCalls("remove")
        .filter((c) => (c.args as { paths: string[] }).paths.includes("q001")).length;
    }
    // Run 1: failing first page skipped, next page deleted. Run 2 resumes from the persisted
    // cursor and finishes the rest. Only the persistently failing batch remains, and it keeps
    // being retried on later passes without blocking anything else.
    expect(runs).toEqual([3, 3, 0, 0, 0, 0]);
    expect([...w.objects["evidence-uploads"]].sort()).toEqual(["q000", "q001", "q002"]);
    expect(failingAttempts).toBeGreaterThanOrEqual(3);
  });

  it("counts only objects actually deleted when an overlapping run removed some first", async () => {
    const w = world({ quarantine: names("q", 4) });
    const admin = fakeAdmin(w.options({ remove: (_b, paths) => paths.slice(0, 1) }));
    const summary = await runEvidenceCleanup(admin.client, { pageSize: 10 });
    expect(summary.quarantineDeleted).toBe(1);
  });

  it("keeps the cursor on a listing failure and still sweeps the other bucket", async () => {
    const w = world({ evidence: ["e1"], cursors: { "evidence-uploads": "q005" } });
    const admin = fakeAdmin(
      w.options({ rpc: { list_quarantine_garbage: () => ({ error: { message: "db down" } }) } }),
    );
    const summary = await runEvidenceCleanup(admin.client);
    expect(summary).toMatchObject({ failures: 1, orphansDeleted: 1 });
    expect(w.cursors.get("evidence-uploads")).toBe("q005");
  });

  it("stops within its time budget", async () => {
    let t = 0;
    const w = world();
    const admin = fakeAdmin(
      w.options({
        rpc: {
          expire_evidence_uploads: () => {
            t += 100;
            return { data: 200 };
          },
        },
      }),
    );
    const summary = await runEvidenceCleanup(admin.client, { budgetMs: 250, expireBatch: 200, now: () => t });
    expect(summary.budgetExhausted).toBe(true);
    expect(admin.rpcCalls("expire_evidence_uploads")).toHaveLength(3);
    expect(admin.storageCalls("remove")).toEqual([]);
  });

  it("is idempotent: a second run over a clean state deletes nothing", async () => {
    const w = world({ quarantine: names("q", 3) });
    const first = await runEvidenceCleanup(fakeAdmin(w.options()).client);
    const second = await runEvidenceCleanup(fakeAdmin(w.options()).client);
    expect(first.quarantineDeleted).toBe(3);
    expect(second.quarantineDeleted).toBe(0);
  });
});

describe("runEvidenceCleanup — text-extraction recovery", () => {
  const good = new TextEncoder().encode("Telegram @NovaTradeCapital");

  function withPending(rows: { id: string; bytes: Uint8Array | null; hash?: string }[]) {
    const w = world();
    return fakeAdmin(
      w.options({
        select: (table, query) => {
          expect(table).toBe("evidence_files");
          expect(query.filters).toEqual(
            expect.arrayContaining([
              ["eq", "extraction_status", "pending"],
              ["in", "extraction_path", ["direct_text", "pdf_text_layer"]],
              ["lt", "uploaded_at", expect.any(String)],
            ]),
          );
          return {
            data: rows.map((r) => ({
              id: r.id,
              storage_path: `rep/${r.id}.txt`,
              mime_type: "text/plain",
              content_hash: r.hash ?? (r.bytes ? sha(r.bytes) : "0".repeat(64)),
            })),
          };
        },
        download: (bucket, path) => {
          expect(bucket).toBe("evidence");
          const row = rows.find((r) => path === `rep/${r.id}.txt`);
          return row?.bytes ?? { error: "Object not found" };
        },
      }),
    );
  }

  it("re-extracts accepted evidence left pending after a crash, only after verifying its hash", async () => {
    const admin = withPending([{ id: "ok", bytes: good }]);
    const summary = await runEvidenceCleanup(admin.client, { now: () => Date.parse("2026-12-02T12:00:00Z") });
    expect(summary.extractionsRecovered).toBe(1);
    const select = admin.calls.find((c) => c.kind === "select")!.args as { filters: [string, string, unknown][] };
    expect(select.filters).toContainEqual(["lt", "uploaded_at", "2026-12-02T11:50:00.000Z"]); // 10-minute grace
    const update = admin.calls.find((c) => c.kind === "update")!.args as Record<string, unknown>;
    expect(update).toEqual({
      values: { extraction_status: "succeeded", extraction_error: null, extracted_text: "Telegram @NovaTradeCapital" },
      id: "ok",
      filters: [["id", "ok"], ["extraction_status", "pending"]], // idempotent conditional update
    });
  });

  it("marks tampered or missing stored files as failed instead of extracting them", async () => {
    const admin = withPending([
      { id: "tampered", bytes: good, hash: "f".repeat(64) },
      { id: "missing", bytes: null },
    ]);
    const summary = await runEvidenceCleanup(admin.client);
    expect(summary.extractionsRecovered).toBe(2);
    expect(admin.updates.map((u) => [u.id, u.values.extraction_error])).toEqual([
      ["tampered", "The stored evidence file does not match its recorded hash."],
      ["missing", "The stored evidence file is missing."],
    ]);
  });
});

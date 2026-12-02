// Evidence upload cleanup and recovery (run by the authenticated Vercel Cron endpoint).
// Server-only.
//
// 1. Expire overdue reservations and lapsed processing leases (bounded batches,
//    FOR UPDATE SKIP LOCKED — overlapping runs never transition a row twice).
// 2. Delete quarantine objects with no ACTIVE reservation (expired, rejected, finalized
//    leftovers, late uploads made with still-valid tokens, unknown paths).
// 3. Delete `evidence` objects with no evidence_files row and no non-terminal reservation
//    (failed copies/inserts, crashed workers). Finalized evidence is never a candidate.
// 4. Recover text extraction for accepted evidence left in 'pending' (e.g. a worker that
//    died after the finalize commit). Idempotent; verifies the stored bytes' SHA-256.
//
// Candidates come from service-role-only SQL functions (keyset pages by object name);
// deletion always goes through the Storage API. Each bucket sweep resumes from a cursor
// persisted in the database and wraps around, so every object is visited within a bounded
// number of runs even when a run exhausts its budget or a batch fails (the cursor advances
// past failed batches; they are retried on the next pass). Every step is idempotent.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EVIDENCE_BUCKET, QUARANTINE_BUCKET } from "@/lib/evidence/uploadTypes";
import { listPendingTextExtractions, recoverTextExtraction } from "./storageService";

export interface CleanupSummary {
  expired: number;
  quarantineDeleted: number;
  orphansDeleted: number;
  extractionsRecovered: number;
  failures: number;
  budgetExhausted: boolean;
}

export interface CleanupOptions {
  budgetMs?: number;
  pageSize?: number;
  expireBatch?: number;
  extractionBatch?: number;
  /** Pending extractions younger than this are left to their in-flight finalization. */
  extractionMinAgeMs?: number;
  now?: () => number;
}

export async function runEvidenceCleanup(
  admin: SupabaseClient,
  options: CleanupOptions = {},
): Promise<CleanupSummary> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? 45_000);
  const pageSize = options.pageSize ?? 100;
  const expireBatch = options.expireBatch ?? 200;
  const summary: CleanupSummary = {
    expired: 0,
    quarantineDeleted: 0,
    orphansDeleted: 0,
    extractionsRecovered: 0,
    failures: 0,
    budgetExhausted: false,
  };
  const outOfTime = () => {
    if (now() >= deadline) summary.budgetExhausted = true;
    return summary.budgetExhausted;
  };

  // 1. Expire reservations.
  while (!outOfTime()) {
    const { data, error } = await admin.rpc("expire_evidence_uploads", { p_report_id: null, p_limit: expireBatch });
    if (error) {
      console.error("cleanup: expiry batch failed", { error: error.message });
      summary.failures++;
      break;
    }
    const count = Number(data ?? 0);
    summary.expired += count;
    if (count < expireBatch) break;
  }

  // 2 + 3. Sweep a bucket from its persisted cursor, then wrap around to it.
  async function sweep(bucket: string, listFn: string): Promise<number> {
    let deleted = 0;
    const stored = await admin.rpc("get_cleanup_cursor", { p_bucket: bucket });
    if (stored.error) {
      console.error("cleanup: cursor read failed", { bucket, error: stored.error.message });
      summary.failures++;
    }
    const start = (stored.data as string | null) ?? null;

    const saveCursor = async (name: string) => {
      const { error } = await admin.rpc("set_cleanup_cursor", { p_bucket: bucket, p_last_name: name });
      if (error) console.error("cleanup: cursor write failed", { bucket, error: error.message });
    };

    // Window 1: (cursor, end]. Window 2 (only after reaching the end): [start, cursor).
    const windows: { after: string | null; before: string | null }[] =
      start === null ? [{ after: null, before: null }] : [{ after: start, before: null }, { after: null, before: start }];

    for (const [index, window] of windows.entries()) {
      let cursor = window.after;
      let reachedEnd = false;
      while (!outOfTime()) {
        const { data, error } = await admin.rpc(listFn, {
          p_after: cursor,
          p_before: window.before,
          p_limit: pageSize,
        });
        if (error) {
          console.error("cleanup: listing failed", { bucket, error: error.message });
          summary.failures++;
          return deleted; // keep the cursor; the next run resumes here
        }
        const names = (data ?? []) as string[];
        if (names.length > 0) {
          const removed = await admin.storage.from(bucket).remove(names);
          if (removed.error) {
            // Skip this batch: the cursor moves past it; it is retried on the next pass.
            console.error("cleanup: delete batch failed", { bucket, count: names.length, error: removed.error.message });
            summary.failures += names.length;
          } else {
            // Count objects actually deleted (an overlapping run may have removed some).
            deleted += Array.isArray(removed.data) ? removed.data.length : 0;
          }
          cursor = names[names.length - 1];
          await saveCursor(cursor);
        }
        if (names.length < pageSize) {
          reachedEnd = true;
          break;
        }
      }
      if (!reachedEnd) return deleted; // budget exhausted mid-window; resume next run
      if (index === 0 && windows.length === 2) {
        // Reached the end of the name space: the next pass starts from the beginning.
        await saveCursor("");
      }
    }
    return deleted;
  }

  if (!outOfTime()) summary.quarantineDeleted = await sweep(QUARANTINE_BUCKET, "list_quarantine_garbage");
  if (!outOfTime()) summary.orphansDeleted = await sweep(EVIDENCE_BUCKET, "list_evidence_orphans");

  // 4. Recover text extraction for accepted evidence still pending.
  if (!outOfTime()) {
    const rows = await listPendingTextExtractions(admin, {
      limit: options.extractionBatch ?? 5,
      olderThan: new Date(now() - (options.extractionMinAgeMs ?? 10 * 60_000)),
    });
    for (const row of rows) {
      if (outOfTime()) break;
      const outcome = await recoverTextExtraction(admin, row);
      if (outcome === "succeeded" || outcome === "failed") summary.extractionsRecovered++;
      else if (outcome === "error") summary.failures++;
    }
  }

  return summary;
}

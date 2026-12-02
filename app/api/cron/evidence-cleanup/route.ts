// Vercel Cron: GET /api/cron/evidence-cleanup (schedule in vercel.json).
// Authenticated by CRON_SECRET (constant-time); fails closed when the secret is missing.
// The response contains counts only — never storage paths or upload tokens.
import { NextResponse, type NextRequest } from "next/server";
import { runEvidenceCleanup } from "@/lib/storage/evidenceCleanup";
import { withCronAuthorizedAdmin } from "@/lib/supabase/systemAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  try {
    const outcome = await withCronAuthorizedAdmin(request.headers.get("authorization"), (admin) =>
      runEvidenceCleanup(admin, { budgetMs: 45_000 }),
    );

    if (outcome.status === "not_configured") {
      console.error("evidence cleanup cron: CRON_SECRET is not configured (min 16 characters)");
      return NextResponse.json({ error: "not_configured" }, { status: 500, headers: NO_STORE });
    }
    if (outcome.status === "unauthorized") {
      return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
    }

    console.info("evidence cleanup cron completed", outcome.result);
    return NextResponse.json(outcome.result, { status: 200, headers: NO_STORE });
  } catch (error) {
    console.error("evidence cleanup cron failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: "cleanup_failed" }, { status: 500, headers: NO_STORE });
  }
}

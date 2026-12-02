// POST /api/extract/retry/[reportId] — re-runs AI indicator extraction (Task 5.2) without
// re-uploading evidence. Idempotent: stored evidence text is reused and duplicate
// indicators are skipped by the database.
//
// Route handlers (unlike Server Actions) get no built-in CSRF protection, so this route
// requires a same-origin request (Origin must match Host) before doing any work, then the
// usual getUser() + report-owner authorization.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { extractIndicatorsAsReportOwner, SESSION_EXPIRED } from "@/lib/extraction/indicatorService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === (request.headers.get("x-forwarded-host") ?? request.headers.get("host"));
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ reportId: string }> }) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-site requests are not allowed." }, { status: 403, headers: NO_STORE });
  }
  const { reportId } = await params;
  if (!z.string().uuid().safeParse(reportId).success) {
    return NextResponse.json({ error: "Invalid report reference." }, { status: 400, headers: NO_STORE });
  }

  const result = await extractIndicatorsAsReportOwner(reportId);
  if (!result.ok) {
    if (result.rateLimited) {
      const retryAfter = String(result.retryAfterSeconds ?? 60);
      return NextResponse.json(
        { error: result.error, rateLimited: true, retryAfterSeconds: Number(retryAfter) },
        { status: 429, headers: { ...NO_STORE, "Retry-After": retryAfter } },
      );
    }
    const status = result.error === SESSION_EXPIRED ? 401 : /Only the report author/.test(result.error) ? 403 : 500;
    return NextResponse.json({ error: result.error }, { status, headers: NO_STORE });
  }
  return NextResponse.json(result.data, { status: 200, headers: NO_STORE });
}

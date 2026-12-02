// Investigation report download (Task 14.2): Markdown attachment. getUser() first, then an
// RLS read as the signed-in Analyst; read-only, no service-role client.
import { NextResponse } from "next/server";
import { z } from "zod";
import { loadInvestigationReport } from "@/lib/investigation/reportLoader";
import { toMarkdown } from "@/lib/investigation/reportView";
import { requireAnalyst, UnauthorizedError } from "@/lib/supabase/requireAnalyst";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  try {
    const { supabase, user } = await requireAnalyst();
    const view = await loadInvestigationReport(supabase, id, user.id);
    if (!view) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    return new NextResponse(toMarkdown(view), {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="investigation-${id.slice(0, 8)}.md"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof UnauthorizedError) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
    console.error("investigation report download failed", { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: "download_failed" }, { status: 500, headers: NO_STORE });
  }
}

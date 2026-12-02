"use server";

// createReport Server Action (Task 4.1). Identity comes only from getUser(); nothing
// security-sensitive (analyst id, hashes, storage paths, content types) is read from the
// form, and no file bytes are accepted (Vercel request-body limits): the browser sends
// file claims (name/type/size), receives per-file upload grants for the quarantine
// bucket, uploads directly to Storage and then finalizes each file (app/evidence/actions).
import {
  authorizeUploadsAsReportOwner,
  manifestListSchema,
  SESSION_EXPIRED,
  validateManifests,
} from "@/lib/evidence/evidenceUploads";
import type { UploadGrant } from "@/lib/evidence/uploadTypes";
import { validateReportSubmission, type ReportField } from "@/lib/reports/reportValidation";
import { MAX_EVIDENCE_FILES_PER_REPORT } from "@/lib/storage/fileValidation";
import { requireAnalyst, UnauthorizedError, type AnalystContext } from "@/lib/supabase/requireAnalyst";

export type CreateReportField = ReportField | "evidence";

export type CreateReportState =
  | {
      status: "error";
      formError?: string;
      fieldErrors?: Partial<Record<CreateReportField, string>>;
      fileErrors?: string[];
    }
  | { status: "created"; reportId: string; uploads: UploadGrant[]; fileErrors: string[] };

function parseManifests(raw: FormDataEntryValue | null): unknown {
  if (raw === null || raw === "") return [];
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function createReport(formData: FormData): Promise<CreateReportState> {
  let ctx: AnalystContext;
  try {
    ctx = await requireAnalyst();
  } catch (error) {
    if (error instanceof UnauthorizedError) return { status: "error", formError: SESSION_EXPIRED };
    throw error;
  }

  // Evidence bytes must go directly to Storage, never through this action.
  for (const [, value] of formData.entries()) {
    if (typeof value !== "string") {
      return { status: "error", formError: "Files must be uploaded directly, not with the form." };
    }
  }

  const validation = validateReportSubmission({
    title: formData.get("title"),
    description: formData.get("description"),
    manualUrls: formData.get("manualUrls"),
    manualPhones: formData.get("manualPhones"),
  });
  const fieldErrors: Partial<Record<CreateReportField, string>> = validation.success
    ? {}
    : { ...validation.fieldErrors };

  // Validate every file claim before anything is created.
  const rawManifests = parseManifests(formData.get("evidenceManifests"));
  const manifestArray = Array.isArray(rawManifests) ? rawManifests : null;
  let fileErrors: string[] = [];
  let validManifests: ReturnType<typeof validateManifests>["valid"] = [];

  if (manifestArray === null) {
    fieldErrors.evidence = "The selected files could not be read. Select them again.";
  } else if (manifestArray.length > MAX_EVIDENCE_FILES_PER_REPORT) {
    fieldErrors.evidence = `Attach at most ${MAX_EVIDENCE_FILES_PER_REPORT} files.`;
  } else if (manifestArray.length > 0) {
    const parsed = manifestListSchema.safeParse(manifestArray);
    if (!parsed.success) {
      fieldErrors.evidence = "The selected files could not be read. Select them again.";
    } else {
      const checked = validateManifests(parsed.data);
      validManifests = checked.valid;
      fileErrors = checked.errors;
    }
  }

  if (!validation.success || fieldErrors.evidence || fileErrors.length > 0) {
    return { status: "error", fieldErrors, fileErrors };
  }

  const { data: report, error: insertError } = await ctx.supabase
    .from("scam_reports")
    .insert({
      analyst_id: ctx.user.id, // from getUser(), never from the form
      title: validation.data.title,
      description: validation.data.description,
      manual_urls: validation.data.manualUrls,
      manual_phones: validation.data.manualPhones,
    })
    .select("id")
    .single();

  if (insertError || !report) {
    console.error("report insert failed", { error: insertError?.message });
    return { status: "error", formError: "The report could not be saved. Please try again." };
  }

  if (validManifests.length === 0) {
    return { status: "created", reportId: report.id, uploads: [], fileErrors: [] };
  }

  const { grants, errors } = await authorizeUploadsAsReportOwner(report.id, validManifests);
  return { status: "created", reportId: report.id, uploads: grants, fileErrors: errors };
}

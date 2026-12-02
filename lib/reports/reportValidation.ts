import { z } from "zod";

// Report submission validation (Task 4.1; Requirements 1.1, 1.3, 1.5; Property 10).
// Shared by the Server Action (authoritative) and the form (fast feedback).

export const MAX_REPORT_TEXT_LENGTH = 10_000;
export const MAX_MANUAL_ENTRIES = 20;
const MAX_URL_LENGTH = 2048;
const MAX_PHONE_LENGTH = 32;

/** Removes NUL bytes (design: Input Sanitization) and surrounding whitespace. */
export function sanitizeText(value: unknown): unknown {
  return typeof value === "string" ? value.replace(/\u0000/g, "").trim() : value;
}

function requiredText(fieldLabel: string) {
  return z.preprocess(
    sanitizeText,
    z
      .string({ required_error: `${fieldLabel} is required.`, invalid_type_error: `${fieldLabel} is required.` })
      .min(1, `${fieldLabel} is required.`)
      .max(MAX_REPORT_TEXT_LENGTH, `${fieldLabel} must be ${MAX_REPORT_TEXT_LENGTH.toLocaleString("en-US")} characters or fewer.`),
  );
}

/** One entry per line; blank lines ignored. */
export function splitLines(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .replace(/\u0000/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const manualUrl = z
  .string()
  .max(MAX_URL_LENGTH, `Each URL must be ${MAX_URL_LENGTH} characters or fewer.`)
  // Raw capture only (normalized in a later task): reject whitespace/control characters.
  .refine((v) => !/[\s\u0000-\u001f\u007f]/.test(v), "URLs cannot contain spaces or control characters.");

const manualPhone = z
  .string()
  .max(MAX_PHONE_LENGTH, `Each phone number must be ${MAX_PHONE_LENGTH} characters or fewer.`)
  .regex(/^\+?[0-9()\-.\s]+$/, "Phone numbers may contain only digits, spaces, +, -, ., ( and ).")
  .refine((v) => (v.match(/\d/g) ?? []).length >= 5, "Phone numbers must contain at least 5 digits.");

export const reportSubmissionSchema = z.object({
  title: requiredText("Title"),
  description: requiredText("Description"),
  manualUrls: z.preprocess(
    splitLines,
    z.array(manualUrl).max(MAX_MANUAL_ENTRIES, `Enter at most ${MAX_MANUAL_ENTRIES} URLs.`),
  ),
  manualPhones: z.preprocess(
    splitLines,
    z.array(manualPhone).max(MAX_MANUAL_ENTRIES, `Enter at most ${MAX_MANUAL_ENTRIES} phone numbers.`),
  ),
});

export type ReportSubmission = z.infer<typeof reportSubmissionSchema>;
export type ReportField = keyof ReportSubmission;

export function validateReportSubmission(
  input: Record<string, unknown>,
):
  | { success: true; data: ReportSubmission }
  | { success: false; fieldErrors: Partial<Record<ReportField, string>> } {
  const result = reportSubmissionSchema.safeParse(input);
  if (result.success) return { success: true, data: result.data };

  const fieldErrors: Partial<Record<ReportField, string>> = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0] as ReportField;
    fieldErrors[field] ??= issue.message;
  }
  return { success: false, fieldErrors };
}

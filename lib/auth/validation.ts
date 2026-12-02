import { z } from "zod";

// Client-side validation gives fast feedback only; Supabase Auth remains the authority
// (it enforces the project's own password policy and credential checks).

const email = z
  .string()
  .trim()
  .min(1, "Enter your email address.")
  .max(254, "Email address is too long.")
  .email("Enter a valid email address.");

export const signInSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password."),
});

export const signUpSchema = z
  .object({
    email,
    // 72 bytes is the bcrypt input limit used by Supabase Auth.
    password: z
      .string()
      .min(8, "Use at least 8 characters.")
      .max(72, "Use at most 72 characters."),
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match.",
  });

export type FieldErrors<T extends string> = Partial<Record<T, string>>;

/** Validates form input and returns either parsed data or first-error-per-field messages. */
export function validateForm<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
):
  | { success: true; data: z.infer<T> }
  | { success: false; errors: FieldErrors<string> } {
  const result = schema.safeParse(input);
  if (result.success) return { success: true, data: result.data };

  const errors: FieldErrors<string> = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? "form");
    errors[field] ??= issue.message;
  }
  return { success: false, errors };
}

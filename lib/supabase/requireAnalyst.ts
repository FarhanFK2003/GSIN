// Shared auth guard for Server Actions and Route Handlers.
//
// Enforces the design's service-role authorization sequence:
//   (1) create the SSR client  →  (2) getUser() confirms an authenticated Analyst
//   →  (3) authorize the specific operation  →  (4) only then create the admin client.
//
// getUser() is used (never getSession()) because it re-validates the JWT with
// Supabase Auth instead of trusting the cookie-cached session.
import "server-only";
import type { User } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "./admin";
import { createSupabaseServerClient } from "./server";

export class UnauthorizedError extends Error {
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "Forbidden") {
    super(message);
    this.name = "ForbiddenError";
  }
}

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type SupabaseAdminClient = ReturnType<typeof createSupabaseAdminClient>;

export interface AnalystContext {
  /** The authenticated Analyst, as re-validated by Supabase Auth. */
  user: User;
  /** RLS-scoped client acting as that Analyst. */
  supabase: SupabaseServerClient;
}

/** Steps 1–2: authenticate the caller. Throws UnauthorizedError if there is no valid user. */
export async function requireAnalyst(): Promise<AnalystContext> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    throw new UnauthorizedError();
  }

  return { user, supabase };
}

/**
 * Steps 1–4: authenticate, authorize the specific operation, then run it with the
 * service-role client. The admin client is never created unless both checks pass.
 *
 * `authorize` must return true for the operation to proceed; returning false
 * throws ForbiddenError. It may also throw its own error with a specific reason.
 */
export async function withAuthorizedAdmin<T>(
  authorize: (ctx: AnalystContext) => boolean | Promise<boolean>,
  operation: (admin: SupabaseAdminClient, ctx: AnalystContext) => Promise<T>,
): Promise<T> {
  const ctx = await requireAnalyst();

  if (!(await authorize(ctx))) {
    throw new ForbiddenError();
  }

  const admin = createSupabaseAdminClient();
  return operation(admin, ctx);
}

// Authorization guard for system jobs (design.md "Service-Role Boundary" → "Authenticated
// system jobs"). The Vercel Cron cleanup endpoint is not an Analyst, so instead of
// getUser() it must present `Authorization: Bearer <CRON_SECRET>`. Only after that check
// passes is the service-role client created.
import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { createSupabaseAdminClient } from "./admin";

export type CronAuthorization = "ok" | "unauthorized" | "not_configured";

const MIN_SECRET_LENGTH = 16;

/** Constant-time check of the Authorization header; fails closed without a strong secret. */
export function authorizeCronRequest(authorizationHeader: string | null): CronAuthorization {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) return "not_configured";

  // Hash both sides so the comparison is constant-time regardless of input length.
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  const actual = createHash("sha256").update(authorizationHeader ?? "").digest();
  return timingSafeEqual(expected, actual) ? "ok" : "unauthorized";
}

export async function withCronAuthorizedAdmin<T>(
  authorizationHeader: string | null,
  operation: (admin: ReturnType<typeof createSupabaseAdminClient>) => Promise<T>,
): Promise<{ status: "ok"; result: T } | { status: "unauthorized" } | { status: "not_configured" }> {
  const authorization = authorizeCronRequest(authorizationHeader);
  if (authorization === "unauthorized") return { status: "unauthorized" };
  if (authorization === "not_configured") return { status: "not_configured" };
  return { status: "ok", result: await operation(createSupabaseAdminClient()) };
}

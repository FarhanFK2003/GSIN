// Service-role Supabase client. BYPASSES Row-Level Security.
//
// - `server-only` makes the build fail if this module enters a Client Component graph.
// - SUPABASE_SERVICE_ROLE_KEY is never NEXT_PUBLIC_-prefixed, so it is never inlined
//   into browser bundles.
// - Do not call this directly from Server Actions / Route Handlers: use
//   `withAuthorizedAdmin` from ./requireAnalyst, which authenticates the Analyst and
//   authorizes the operation first.
// - `server-only` resolves to a no-op only under the React Server Components
//   ("react-server") export condition that Next.js applies to server code. Imported
//   anywhere else — including a plain Node CLI process — it throws at import time.
//   The seed script (Task 11, `npm run seed`) runs Node with `--conditions=react-server`,
//   so it uses this same client; no other CLI entry point exists.
import "server-only";
import { createClient } from "@supabase/supabase-js";

export function createSupabaseAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Supabase admin client is not configured — set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (server-only).",
    );
  }

  return createClient(url, serviceRoleKey, {
    auth: {
      // Stateless server use: never persist or refresh a session for the service role.
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

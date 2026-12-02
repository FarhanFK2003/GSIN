// Public Supabase configuration shared by the browser, server, and middleware clients.
//
// NEXT_PUBLIC_* variables must be referenced with literal `process.env.X` access so
// Next.js can inline them into the browser bundle. Validation is lazy: it runs when
// a client is created, never at module load.

export interface SupabasePublicEnv {
  url: string;
  anonKey: string;
}

export const SUPABASE_NOT_CONFIGURED_MESSAGE =
  "Supabase is not configured — set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.local.example).";

/** Returns the public Supabase config, or null when it is missing. Never throws. */
export function readSupabasePublicEnv(): SupabasePublicEnv | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

/** Returns the public Supabase config; throws a descriptive error when it is missing. */
export function getSupabasePublicEnv(): SupabasePublicEnv {
  const env = readSupabasePublicEnv();
  if (!env) {
    throw new Error(SUPABASE_NOT_CONFIGURED_MESSAGE);
  }
  return env;
}

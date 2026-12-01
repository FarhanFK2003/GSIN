// Public Supabase configuration shared by the browser, server, and middleware clients.
//
// NEXT_PUBLIC_* variables must be referenced with literal `process.env.X` access so
// Next.js can inline them into the browser bundle. Validation is lazy: it runs when
// a client is created, never at module load.

export function getSupabasePublicEnv(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      "Supabase is not configured — set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.local.example).",
    );
  }

  return { url, anonKey };
}

"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SIGN_IN_PATH } from "@/lib/auth/redirect";
import { readSupabasePublicEnv } from "@/lib/supabase/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Supabase SSR session cookies: sb-<project-ref>-auth-token, possibly chunked (".0", ".1").
const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

/**
 * Signs the Analyst out on the server: revokes the session with Supabase Auth and clears
 * the session cookies, then returns to the sign-in page. Implemented as a Server Action
 * (POST with Next.js origin checks), so a cross-site link cannot sign a user out.
 */
export async function signOut(): Promise<never> {
  if (!readSupabasePublicEnv()) {
    redirect(`${SIGN_IN_PATH}?error=not_configured`);
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signOut();

  if (error) {
    // supabase-js keeps the local session when the revoke request itself fails (e.g.
    // network error). Still end the session in this browser by deleting its cookies.
    const cookieStore = await cookies();
    for (const { name } of cookieStore.getAll()) {
      if (SUPABASE_AUTH_COOKIE.test(name)) cookieStore.delete(name);
    }
    redirect(`${SIGN_IN_PATH}?error=sign_out_failed`);
  }

  redirect(`${SIGN_IN_PATH}?signed_out=1`);
}

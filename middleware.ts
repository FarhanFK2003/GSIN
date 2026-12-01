// Refreshes the Supabase session on every matched request and redirects
// unauthenticated visitors to the sign-in page (design: "Supabase SSR Integration").
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabasePublicEnv } from "@/lib/supabase/env";

type CookieToSet = { name: string; value: string; options: CookieOptions };

const SIGN_IN_PATH = "/auth/sign-in";

function isAuthRoute(pathname: string): boolean {
  return pathname === "/auth" || pathname.startsWith("/auth/");
}

export async function middleware(request: NextRequest) {
  const { url, anonKey } = getSupabasePublicEnv();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: CookieToSet[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  // Do not run other code between createServerClient and getUser():
  // getUser() re-validates the JWT and triggers the session refresh.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && !isAuthRoute(request.nextUrl.pathname)) {
    const redirect = NextResponse.redirect(new URL(SIGN_IN_PATH, request.url));
    // Carry over any cookies Supabase set (e.g. clearing an expired session).
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  return response;
}

export const config = {
  // Skip Next.js internals and static assets; everything else is session-checked.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};

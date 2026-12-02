// Refreshes the Supabase session on every matched request and redirects
// unauthenticated visitors to the sign-in page (design: "Supabase SSR Integration").
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAuthPath, signInPathFor } from "@/lib/auth/redirect";
import { readSupabasePublicEnv, SUPABASE_NOT_CONFIGURED_MESSAGE } from "@/lib/supabase/env";

type CookieToSet = { name: string; value: string; options: CookieOptions };

let warnedNotConfigured = false;

function redirectToSignIn(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  return NextResponse.redirect(new URL(signInPathFor(`${pathname}${search}`), request.url));
}

/** System endpoints that authenticate themselves (CRON_SECRET), not with a user session. */
function isSystemJobPath(pathname: string): boolean {
  return pathname.startsWith("/api/cron/");
}

export async function middleware(request: NextRequest) {
  if (isSystemJobPath(request.nextUrl.pathname)) {
    return NextResponse.next({ request });
  }

  const isAuthRoute = isAuthPath(request.nextUrl.pathname);
  const env = readSupabasePublicEnv();

  // Missing configuration fails closed: protected pages are never served, while the
  // auth pages still render and explain the problem instead of returning a 500.
  if (!env) {
    if (!warnedNotConfigured) {
      console.error(SUPABASE_NOT_CONFIGURED_MESSAGE);
      warnedNotConfigured = true;
    }
    return isAuthRoute ? NextResponse.next({ request }) : redirectToSignIn(request);
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(env.url, env.anonKey, {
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

  if (!user && !isAuthRoute) {
    const redirect = redirectToSignIn(request);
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

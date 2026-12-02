// Email-confirmation landing for sign-up links (Supabase Auth, @supabase/ssr).
//
// Supports both link styles Supabase can send:
//   ?token_hash=…&type=signup|email   — Supabase's recommended SSR email template
//   ?code=…                           — default template with the PKCE flow
// The session cookies are written by the server client; `next` is validated so the
// link cannot be abused as an open redirect.
import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath, SIGN_IN_PATH } from "@/lib/auth/redirect";
import { readSupabasePublicEnv } from "@/lib/supabase/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES: ReadonlySet<EmailOtpType> = new Set<EmailOtpType>(["signup", "email"]);

function signInWithError(request: NextRequest, code: string): NextResponse {
  const url = new URL(SIGN_IN_PATH, request.url);
  url.searchParams.set("error", code);
  return NextResponse.redirect(url);
}

export async function GET(request: NextRequest) {
  if (!readSupabasePublicEnv()) {
    return signInWithError(request, "not_configured");
  }

  const params = request.nextUrl.searchParams;
  const nextPath = safeNextPath(params.get("next"));
  const tokenHash = params.get("token_hash");
  const type = params.get("type") as EmailOtpType | null;
  const code = params.get("code");

  const supabase = await createSupabaseServerClient();

  let error: unknown = null;
  if (tokenHash && type && ALLOWED_OTP_TYPES.has(type)) {
    ({ error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash }));
  } else if (code) {
    ({ error } = await supabase.auth.exchangeCodeForSession(code));
  } else {
    return signInWithError(request, "confirmation_failed");
  }

  if (error) {
    return signInWithError(request, "confirmation_failed");
  }
  return NextResponse.redirect(new URL(nextPath, request.url));
}

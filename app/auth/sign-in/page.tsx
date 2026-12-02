import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/app/auth/_components/form-controls";
import { redirectIfSignedIn } from "@/app/auth/_lib/redirect-if-signed-in";
import { AUTH_NOT_CONFIGURED_MESSAGE, describeRedirectError } from "@/lib/auth/errors";
import { safeNextPath } from "@/lib/auth/redirect";
import { readSupabasePublicEnv } from "@/lib/supabase/env";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in — GSIN" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const nextPath = safeNextPath(params.next);
  const configured = readSupabasePublicEnv() !== null;

  if (configured) {
    await redirectIfSignedIn(nextPath);
  }

  const redirectError = describeRedirectError(params.error);
  const signedOut = params.signed_out === "1";

  return (
    <>
      <h2 className="text-lg font-semibold text-white">Analyst sign in</h2>
      <p className="mt-1 text-sm text-slate-400">Use your GSIN analyst credentials.</p>

      <div className="mt-6 space-y-4">
        {!configured ? <Alert tone="error">{AUTH_NOT_CONFIGURED_MESSAGE}</Alert> : null}
        {redirectError ? <Alert tone="error">{redirectError}</Alert> : null}
        {signedOut && !redirectError ? <Alert tone="info">You have been signed out.</Alert> : null}

        <SignInForm nextPath={nextPath} disabled={!configured} />
      </div>

      <p className="mt-6 text-center text-sm text-slate-400">
        Need an analyst account?{" "}
        <Link
          href={nextPath === "/" ? "/auth/sign-up" : `/auth/sign-up?next=${encodeURIComponent(nextPath)}`}
          className="font-medium text-cyan-400 hover:text-cyan-300"
        >
          Create one
        </Link>
      </p>
    </>
  );
}

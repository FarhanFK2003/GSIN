import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/app/auth/_components/form-controls";
import { redirectIfSignedIn } from "@/app/auth/_lib/redirect-if-signed-in";
import { AUTH_NOT_CONFIGURED_MESSAGE } from "@/lib/auth/errors";
import { safeNextPath } from "@/lib/auth/redirect";
import { readSupabasePublicEnv } from "@/lib/supabase/env";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Create account — GSIN" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function SignUpPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const nextPath = safeNextPath(params.next);
  const configured = readSupabasePublicEnv() !== null;

  if (configured) {
    await redirectIfSignedIn(nextPath);
  }

  return (
    <>
      <h2 className="text-lg font-semibold text-white">Create analyst account</h2>
      <p className="mt-1 text-sm text-slate-400">Register with your work email address.</p>

      <div className="mt-6 space-y-4">
        {!configured ? <Alert tone="error">{AUTH_NOT_CONFIGURED_MESSAGE}</Alert> : null}
        <SignUpForm nextPath={nextPath} disabled={!configured} />
      </div>

      <p className="mt-6 text-center text-sm text-slate-400">
        Already have an account?{" "}
        <Link
          href={nextPath === "/" ? "/auth/sign-in" : `/auth/sign-in?next=${encodeURIComponent(nextPath)}`}
          className="font-medium text-cyan-400 hover:text-cyan-300"
        >
          Sign in
        </Link>
      </p>
    </>
  );
}

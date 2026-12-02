"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, SubmitButton, TextField } from "@/app/auth/_components/form-controls";
import { AUTH_NOT_CONFIGURED_MESSAGE, describeAuthError } from "@/lib/auth/errors";
import { signUpSchema, validateForm, type FieldErrors } from "@/lib/auth/validation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { SUPABASE_NOT_CONFIGURED_MESSAGE } from "@/lib/supabase/env";

function emailRedirectUrl(nextPath: string): string {
  // NEXT_PUBLIC_APP_URL pins the deployed origin; must be in Supabase's redirect allow-list.
  const origin = process.env.NEXT_PUBLIC_APP_URL || window.location.origin;
  const url = new URL("/auth/confirm", origin);
  url.searchParams.set("next", nextPath);
  return url.toString();
}

export function SignUpForm({ nextPath, disabled }: { nextPath: string; disabled?: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setFormError(null);

    const parsed = validateForm(signUpSchema, { email, password, confirmPassword });
    if (!parsed.success) {
      setFieldErrors(parsed.errors);
      return;
    }
    setFieldErrors({});
    setPending(true);

    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.auth.signUp({
        email: parsed.data.email,
        password: parsed.data.password,
        options: { emailRedirectTo: emailRedirectUrl(nextPath) },
      });
      if (error) {
        setFormError(describeAuthError(error));
        setPending(false);
        return;
      }
      if (data.session) {
        // Email confirmation is disabled for this project: the Analyst is signed in.
        router.replace(nextPath);
        router.refresh();
        return;
      }
      // Same message whether or not the address was already registered (no enumeration).
      setSubmitted(true);
      setPassword("");
      setConfirmPassword("");
      setPending(false);
    } catch (error) {
      setFormError(
        error instanceof Error && error.message === SUPABASE_NOT_CONFIGURED_MESSAGE
          ? AUTH_NOT_CONFIGURED_MESSAGE
          : describeAuthError(error),
      );
      setPending(false);
    }
  }

  if (submitted) {
    return (
      <Alert tone="success">
        Check your inbox. If this address can be registered, we sent a confirmation link —
        open it in this browser to finish signing in.
      </Alert>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      {formError ? <Alert tone="error">{formError}</Alert> : null}
      <TextField
        id="email"
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        error={fieldErrors.email}
        disabled={pending || disabled}
      />
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        error={fieldErrors.password}
        disabled={pending || disabled}
      />
      <TextField
        id="confirmPassword"
        label="Confirm password"
        type="password"
        autoComplete="new-password"
        value={confirmPassword}
        onChange={setConfirmPassword}
        error={fieldErrors.confirmPassword}
        disabled={pending || disabled}
      />
      <SubmitButton
        pending={pending}
        label="Create account"
        pendingLabel="Creating account…"
        disabled={disabled}
      />
    </form>
  );
}

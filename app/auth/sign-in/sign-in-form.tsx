"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, SubmitButton, TextField } from "@/app/auth/_components/form-controls";
import { AUTH_NOT_CONFIGURED_MESSAGE, describeAuthError } from "@/lib/auth/errors";
import { signInSchema, validateForm, type FieldErrors } from "@/lib/auth/validation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { SUPABASE_NOT_CONFIGURED_MESSAGE } from "@/lib/supabase/env";

export function SignInForm({ nextPath, disabled }: { nextPath: string; disabled?: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setFormError(null);

    const parsed = validateForm(signInSchema, { email, password });
    if (!parsed.success) {
      setFieldErrors(parsed.errors);
      return;
    }
    setFieldErrors({});
    setPending(true);

    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithPassword(parsed.data);
      if (error) {
        setFormError(describeAuthError(error));
        setPassword("");
        setPending(false);
        return;
      }
      // Session cookies are now set; navigate and re-render Server Components with them.
      router.replace(nextPath);
      router.refresh();
    } catch (error) {
      setFormError(
        error instanceof Error && error.message === SUPABASE_NOT_CONFIGURED_MESSAGE
          ? AUTH_NOT_CONFIGURED_MESSAGE
          : describeAuthError(error),
      );
      setPending(false);
    }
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
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        error={fieldErrors.password}
        disabled={pending || disabled}
      />
      <SubmitButton pending={pending} label="Sign in" pendingLabel="Signing in…" disabled={disabled} />
    </form>
  );
}

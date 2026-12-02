// Maps Supabase Auth errors to messages that are clear for Analysts without leaking
// account-existence details or raw provider internals.

interface AuthErrorLike {
  code?: string;
  status?: number;
  name?: string;
  message?: string;
}

export const AUTH_NOT_CONFIGURED_MESSAGE =
  "Authentication is not configured for this deployment. Contact the platform administrator.";

const MESSAGES_BY_CODE: Record<string, string> = {
  invalid_credentials: "Incorrect email or password.",
  email_not_confirmed: "Confirm your email address using the link we sent, then sign in.",
  user_banned: "This account has been disabled. Contact the platform administrator.",
  over_request_rate_limit: "Too many attempts. Wait a moment and try again.",
  over_email_send_rate_limit: "Too many emails requested. Wait a few minutes and try again.",
  weak_password: "Choose a stronger password.",
  signup_disabled: "New account registration is disabled. Contact the platform administrator.",
  email_address_invalid: "Enter a valid email address.",
  user_already_exists: "Unable to create an account with these details. Try signing in instead.",
  email_exists: "Unable to create an account with these details. Try signing in instead.",
};

export function describeAuthError(error: unknown): string {
  const err = (typeof error === "object" && error !== null ? error : {}) as AuthErrorLike;

  if (err.code && MESSAGES_BY_CODE[err.code]) {
    return MESSAGES_BY_CODE[err.code];
  }
  if (err.status === 429) {
    return MESSAGES_BY_CODE.over_request_rate_limit;
  }
  // Older Auth servers return no code for bad credentials.
  if (typeof err.message === "string" && /invalid login credentials/i.test(err.message)) {
    return MESSAGES_BY_CODE.invalid_credentials;
  }
  if (err.name === "AuthRetryableFetchError" || (error instanceof TypeError)) {
    return "Unable to reach the authentication service. Check your connection and try again.";
  }
  return "Authentication failed. Please try again.";
}

/** Messages for `?error=` codes set by our own redirects (never echo arbitrary input). */
const REDIRECT_ERROR_MESSAGES: Record<string, string> = {
  confirmation_failed: "That confirmation link is invalid or has expired. Sign in or request a new link.",
  not_configured: AUTH_NOT_CONFIGURED_MESSAGE,
  sign_out_failed:
    "You were signed out of this browser, but the authentication service could not be reached to revoke the session. Sign in and out again when the service is available.",
};

export function describeRedirectError(code: string | string[] | undefined): string | null {
  const value = Array.isArray(code) ? code[0] : code;
  return value ? (REDIRECT_ERROR_MESSAGES[value] ?? null) : null;
}

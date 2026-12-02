// Post-authentication redirect targets ("next" parameters) come from the URL and are
// attacker-controllable. Only same-origin, absolute *paths* are accepted; anything that
// could leave the origin (scheme, protocol-relative "//", backslash tricks, control
// characters) or loop back into the auth pages falls back to the default.

export const DEFAULT_AUTHENTICATED_PATH = "/";
export const SIGN_IN_PATH = "/auth/sign-in";

const MAX_NEXT_LENGTH = 2048;

export function isAuthPath(pathname: string): boolean {
  return pathname === "/auth" || pathname.startsWith("/auth/");
}

export function safeNextPath(
  value: string | string[] | null | undefined,
  fallback: string = DEFAULT_AUTHENTICATED_PATH,
): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (typeof candidate !== "string" || candidate.length === 0) return fallback;
  if (candidate.length > MAX_NEXT_LENGTH) return fallback;
  if (!candidate.startsWith("/")) return fallback;
  if (candidate.startsWith("//") || candidate.includes("\\")) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return fallback;

  // Resolve against a dummy origin to normalize "/a/../b" and confirm it stays same-origin.
  let url: URL;
  try {
    url = new URL(candidate, "http://gsin.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "http://gsin.invalid") return fallback;
  if (isAuthPath(url.pathname)) return fallback;

  return `${url.pathname}${url.search}${url.hash}`;
}

/** Builds the sign-in URL path, preserving a safe return destination. */
export function signInPathFor(nextPath?: string | null): string {
  const next = safeNextPath(nextPath, "");
  if (!next || next === DEFAULT_AUTHENTICATED_PATH) return SIGN_IN_PATH;
  return `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}

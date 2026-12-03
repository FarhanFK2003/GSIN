// HTTP security headers for every response (applied in next.config.ts through `headers()`).
//
// The Content-Security-Policy is derived from what the browser actually loads:
// - scripts: the app's own bundles plus Next.js's inline hydration scripts. Without
//   per-request nonces (which would require generating a nonce in middleware and rendering
//   every page dynamically) Next.js needs 'unsafe-inline' for scripts. 'unsafe-eval' is only
//   allowed in development, where React and the Turbopack dev client need it.
// - styles: the Tailwind stylesheet plus inline styles (React `style` props, Cytoscape and
//   Next.js's own style tags) — 'unsafe-inline'.
// - connections: same-origin Server Actions / route handlers, and the Supabase project
//   origin only (Auth sign-in/sign-up and direct-to-Storage evidence uploads from the
//   browser). No wildcard such as *.supabase.co: exactly the configured project.
// - images: same-origin assets, data:/blob: URLs, and evidence image previews served from
//   60-second signed Storage URLs on the Supabase origin.
// - no fonts, frames, plugins or third-party scripts are used.
// The AI providers are called only from the server, so they never appear here.
//
// The Supabase origin is read from NEXT_PUBLIC_SUPABASE_URL when the configuration is
// evaluated (at build time on Vercel). Like every NEXT_PUBLIC_* value, changing it needs a
// new build.

export interface SecurityHeaderOptions {
  /** NEXT_PUBLIC_SUPABASE_URL; only its origin is used. */
  supabaseUrl?: string;
  /** true for `next dev` (allows 'unsafe-eval' for React / Turbopack development tooling). */
  isDev: boolean;
}

export interface Header {
  key: string;
  value: string;
}

/** The origin (scheme://host[:port]) of an http(s) URL, or null when it is not one. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy({ supabaseUrl, isDev }: SecurityHeaderOptions): string {
  // A missing or invalid Supabase URL adds nothing: the policy fails closed (Supabase calls
  // are blocked), and the app reports the missing configuration anyway.
  const supabase = originOf(supabaseUrl);
  const extra = supabase ? [supabase] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...extra],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...extra],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}

export function securityHeaders(options: SecurityHeaderOptions): Header[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(options) },
    // Never let a browser reinterpret a response (e.g. evidence text) as another MIME type.
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Full URLs (report ids, query strings) stay on this origin; other sites see the origin only.
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Legacy equivalent of frame-ancestors 'none' (clickjacking) for older browsers.
    { key: "X-Frame-Options", value: "DENY" },
    // The app uses none of these browser features.
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
    // Demo deployment: ask search engines not to index any response (including downloads and
    // API responses that carry no HTML metadata). This is not access control.
    { key: "X-Robots-Tag", value: "noindex, nofollow" },
  ];
}

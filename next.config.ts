import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security/securityHeaders";

// Evidence files upload directly from the browser to Supabase Storage (signed upload
// tokens), so Server Actions only carry small text payloads and the default 1 MB body
// limit applies.
const nextConfig: NextConfig = {
  // unpdf (server-only PDF text extraction) is loaded by Node at runtime instead of being
  // bundled by webpack. Bundling rewrote its `import.meta.resolve(...)` call to `({}).resolve`
  // ("Critical dependency: Accessing import.meta directly is unsupported"). Unbundled, the
  // production server runs exactly the module the unit tests exercise.
  serverExternalPackages: ["unpdf"],

  // Do not advertise the framework (X-Powered-By: Next.js).
  poweredByHeader: false,

  // Security headers on every response; see lib/security/securityHeaders.ts for the policy
  // and why each source is allowed.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isDev: process.env.NODE_ENV === "development",
        }),
      },
    ];
  },
};

export default nextConfig;

import type { NextConfig } from "next";

// Evidence files upload directly from the browser to Supabase Storage (signed upload
// tokens), so Server Actions only carry small text payloads and the default 1 MB body
// limit applies.
const nextConfig: NextConfig = {
  // unpdf (server-only PDF text extraction) is loaded by Node at runtime instead of being
  // bundled by webpack. Bundling rewrote its `import.meta.resolve(...)` call to `({}).resolve`
  // ("Critical dependency: Accessing import.meta directly is unsupported"). Unbundled, the
  // production server runs exactly the module the unit tests exercise.
  serverExternalPackages: ["unpdf"],
};

export default nextConfig;

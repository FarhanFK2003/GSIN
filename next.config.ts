import type { NextConfig } from "next";

// Evidence files upload directly from the browser to Supabase Storage (signed upload
// tokens), so Server Actions only carry small text payloads and the default 1 MB body
// limit applies.
const nextConfig: NextConfig = {};

export default nextConfig;

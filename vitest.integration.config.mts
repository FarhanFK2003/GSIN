import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Task 15.1 — genuine Supabase integration tests (`npm run test:integration`). Separate from
// the unit suite: they need a real Supabase instance (GSIN_IT_* variables, see
// integration/README.md) and are reported as skipped without one.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
    },
  },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["integration/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 90_000,
    fileParallelism: false,
    // List every test, so skipped tests and their reason are visible.
    reporters: ["verbose"],
    watch: false,
  },
});

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
    },
  },
  // Compile .tsx components the way Next.js does (automatic JSX runtime) when a test renders
  // one; tsconfig's "jsx": "preserve" is meant for Next's own compiler.
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**", "e2e/**", "integration/**"],
    // Run once by default; `npm test` also passes --run explicitly.
    watch: false,
  },
});

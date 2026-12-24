import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Shared resolves through tsconfig paths, which Bun bundles at build time.
export default defineConfig({
  resolve: {
    alias: {
      "#shared": fileURLToPath(
        new URL("../../packages/shared/src", import.meta.url),
      ),
    },
  },
});

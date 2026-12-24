import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const dirname = path.dirname(fileURLToPath(import.meta.url));

// Worker's tests run from the root; Bun resolves #shared/* through Worker's
// tsconfig paths, and this alias does the same for Vitest.
export default defineConfig({
  resolve: {
    alias: { "#shared": path.join(dirname, "packages/shared/src") },
  },
});

import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path.join(dirname, "src"),
      "#shared": path.join(dirname, "../../packages/shared/src"),
    },
  },
  test: { environment: "node", maxWorkers: 4 },
});

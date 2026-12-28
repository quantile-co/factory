import { defineConfig } from "vitest/config";
import { notShipped, ourPackages } from "./vitest.config.ts";

// Every unit, integration and system test in one run, to measure what any of
// them reaches: `pnpm test:all:coverage` and `pnpm test:all:mutation`.
export default defineConfig({
  resolve: { alias: ourPackages },
  test: {
    name: "all",
    include: ["packages/ts/*/src/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**"],
    coverage: {
      provider: "v8",
      include: ["packages/ts/*/src/**/*.{ts,tsx}"],
      exclude: notShipped,
      reportsDirectory: "out/test/all/coverage/typescript",
      reporter: ["text-summary", "html", "json-summary", "lcovonly"],
      // 70 for lines and 60 for branches are the targets for all tests
      // together. They do not go higher.
      thresholds: { lines: 70, branches: 60 },
    },
  },
});

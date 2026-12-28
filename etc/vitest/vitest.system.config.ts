import { defineConfig } from "vitest/config";
import { notShipped, ourPackages } from "./vitest.config.ts";

// The system tests: an entry point (a command, a job, a route, a router, an
// Amp plugin) called from code, with everything behind it real. A test sits
// next to its entry point.
export default defineConfig({
  resolve: { alias: ourPackages },
  test: {
    name: "system",
    include: ["packages/ts/*/src/**/*.system.test.ts"],
    // The second report says how long each test file took.
    reporters: [
      "default",
      ["json", { outputFile: "out/test/system/results/vitest.json" }],
    ],
    // `pnpm test:system:coverage` turns this on.
    coverage: {
      provider: "v8",
      include: ["packages/ts/*/src/**/*.{ts,tsx}"],
      exclude: notShipped,
      reportsDirectory: "out/test/system/coverage/typescript",
      reporter: ["text-summary", "html", "json-summary", "json"],
      // The gate is on what system tests are for: the entry points. 70 for
      // lines and 60 for branches are the targets. It does not go higher.
      thresholds: {
        "packages/ts/*/src/{amp,cli,jobs,routes,routers}/**": {
          lines: 70,
          branches: 60,
        },
      },
    },
  },
});

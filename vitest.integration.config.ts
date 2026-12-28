import { defineConfig } from "vitest/config";
import { notShipped, ourPackages } from "./vitest.config.ts";

// The integration tests: one adapter against the real thing it talks to, such
// as a process, a server or the file system. A test sits next to its adapter.
export default defineConfig({
  resolve: { alias: ourPackages },
  test: {
    name: "integration",
    include: ["packages/ts/*/src/**/*.integration.test.ts"],
    // The second report says how long each test file took.
    reporters: [
      "default",
      ["json", { outputFile: "out/test/integration/results/vitest.json" }],
    ],
    // `pnpm test:integration:coverage` turns this on.
    coverage: {
      provider: "v8",
      include: ["packages/ts/*/src/**/*.{ts,tsx}"],
      exclude: notShipped,
      reportsDirectory: "out/test/integration/coverage/typescript",
      reporter: ["text-summary", "html", "json-summary", "json"],
      // The gate is on what integration tests are for: the adapters. 40 is
      // the target for them, and it does not go higher. Branches are at 35,
      // which is where they are today: raise it to 40 when the tests get
      // there.
      thresholds: {
        "packages/ts/*/src/adapters/**": { lines: 40, branches: 35 },
      },
    },
  },
});

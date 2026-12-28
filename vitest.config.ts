import { defineConfig } from "vitest/config";

// One run for every package. A test sits next to the code it tests.
export default defineConfig({
  test: {
    include: ["packages/ts/*/src/**/*.test.ts", "nix/**/*.test.ts"],
    exclude: ["**/*.integration.test.ts", "**/node_modules/**"],
  },
});

import { defineConfig } from "vitest/config";

// The tests that start a process or a server, or write real files.
export default defineConfig({
  test: { include: ["packages/ts/*/src/**/*.integration.test.{ts,tsx}"] },
});

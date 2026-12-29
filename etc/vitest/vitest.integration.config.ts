import { defineConfig } from "vitest/config";
import { kindConfig } from "./vitest.config.ts";

// The integration tests: one adapter against the real thing it talks to, such
// as a process, a server or the file system. A test sits next to its adapter.
// The gate is on what integration tests are for: the adapters. 40 is the
// target for them. It does not go higher.
export default defineConfig(
  kindConfig("integration", {
    "packages/ts/*/src/adapters/**": { lines: 40, branches: 40 },
  }),
);

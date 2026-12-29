import { defineConfig } from "vitest/config";
import { kindConfig } from "./vitest.config.ts";

// The system tests: an entry point (a command, a job, a route, a router, an
// Amp plugin) called from code, with everything behind it real. A test sits
// next to its entry point. The gate is on what system tests are for: the
// entry points. 70 for lines and 60 for branches are the targets. It does not
// go higher.
export default defineConfig(
  kindConfig("system", {
    "packages/ts/*/src/{amp,cli,jobs,routes,routers}/**": {
      lines: 70,
      branches: 60,
    },
  }),
);

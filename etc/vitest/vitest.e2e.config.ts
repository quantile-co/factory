import { globSync } from "node:fs";
import { defineConfig } from "vitest/config";

// The two E2E runs that Vitest starts: Bombadil's walk of the UI and
// Schemathesis's run of the public API. Each is one test that starts a tool,
// in apps/ts/<app>/tests/<tool>/, with a global-setup.ts of its own beside it
// that starts the built product. `pnpm test:e2e:bombadil` and
// `pnpm test:e2e:schemathesis` each pick one with --project. Playwright has
// its own runner: playwright.config.ts.
export default defineConfig({
  test: {
    projects: ["bombadil", "schemathesis"].map((tool) => {
      const [globalSetup] = globSync(`apps/ts/*/tests/${tool}/global-setup.ts`);
      return {
        test: {
          name: tool,
          include: [`apps/ts/*/tests/${tool}/**/*.e2e.test.ts`],
          ...(globalSetup === undefined
            ? {}
            : { globalSetup: `./${globalSetup}` }),
        },
      };
    }),
  },
});

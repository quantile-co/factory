import { globSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// The scripted paths through the running product: `pnpm test:e2e:playwright`.
// A path through the pages or routes of one domain is next to them, as
// <name>.playwright.ts. A path that crosses domains is in
// apps/ts/<app>/tests/playwright/. Needs the built product.
const out = "out/test/e2e/playwright";
// Chrome refuses to use its sandbox as root, which is what a container in CI
// runs as.
const asRoot = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
// What starts the product before the paths run, puts its address in APP_URL
// and stops it afterwards: global-setup.ts beside the paths that cross
// domains. Without one, the paths open pages by their full address.
const [globalSetup] = globSync("apps/ts/*/tests/playwright/global-setup.ts");

export default defineConfig({
  testDir: ".",
  testMatch: [
    "packages/ts/*/src/**/*.playwright.ts",
    "apps/ts/*/tests/playwright/**/*.playwright.ts",
  ],
  ...(globalSetup === undefined ? {} : { globalSetup: `./${globalSetup}` }),
  // The paths share one running product, so they run one after another.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  outputDir: `${out}/results`,
  // report.json says how long each test took. The map shows it as
  // test_seconds.
  reporter: [
    ["list"],
    ["html", { outputFolder: `${out}/report`, open: "never" }],
    ["json", { outputFile: `${out}/report.json` }],
  ],
  use: {
    // The tests run in other processes than the setup, and read this again
    // after it.
    ...(process.env.APP_URL === undefined
      ? {}
      : { baseURL: process.env.APP_URL }),
    // Evidence for a person to look at, kept for every test and not only for
    // the ones that fail.
    trace: "on",
    video: "on",
    screenshot: "on",
  },
  projects: [
    {
      name: "chrome",
      // Chrome for Testing in its new headless mode, the browser people use,
      // and not the smaller headless shell. Factory's Playwright module pins
      // the build this Playwright version asks for, so nothing is downloaded.
      use: {
        ...devices["Desktop Chrome"],
        channel: "chromium",
        launchOptions: { args: asRoot },
      },
    },
  ],
});

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type ViteUserConfig } from "vitest/config";

const packages = fileURLToPath(new URL("packages/ts/", import.meta.url));

/** The name in a package's package.json, when the package has a src folder. */
function packageName(folder: string): string | undefined {
  const manifestFile = `${packages}${folder}/package.json`;
  if (!existsSync(`${packages}${folder}/src`) || !existsSync(manifestFile))
    return undefined;
  const manifest: unknown = JSON.parse(readFileSync(manifestFile, "utf8"));
  return typeof manifest === "object" &&
    manifest !== null &&
    "name" in manifest &&
    typeof manifest.name === "string"
    ? manifest.name
    : undefined;
}

/**
 * An import like "@org/traces/services/…" goes to that package's source next
 * to this file, which is the file the package's `exports` name. Without this
 * it would go through node_modules, and that points at the real folder: a
 * mutation run, which tests a copy of the repository, would then run the
 * unchanged code of every other package.
 */
export const ourPackages = (
  existsSync(packages) ? readdirSync(packages) : []
).flatMap((folder) => {
  const name = packageName(folder);
  return name === undefined
    ? []
    : [{ find: name, replacement: `${packages}${folder}/src` }];
});

/** What we ship: no tests, fakes, scripts or shared test code. */
export const notShipped = [
  "**/*.test.{ts,tsx}",
  "**/*.bombadil.ts",
  "**/*.playwright.ts",
  "**/fakes/**",
  "**/scripts/**",
  "**/test/**",
  "**/__snapshots__/**",
];

/** A gate: the least coverage, in percent, of the files a pattern names. */
type Gates = Readonly<
  Record<string, Readonly<{ lines: number; branches: number }>>
>;

/**
 * The run of one kind of test that has its own file ending. Its gate is on
 * the folders that kind of test is for.
 */
export function kindConfig(
  kind: "integration" | "system",
  gates: Gates,
): ViteUserConfig {
  return {
    resolve: { alias: ourPackages },
    test: {
      name: kind,
      include: [`packages/ts/*/src/**/*.${kind}.test.ts`],
      // The second report says how long each test file took.
      reporters: [
        "default",
        ["json", { outputFile: `out/test/${kind}/results/vitest.json` }],
      ],
      // `pnpm test:<kind>:coverage` turns this on.
      coverage: {
        provider: "v8",
        include: ["packages/ts/*/src/**/*.{ts,tsx}"],
        exclude: notShipped,
        reportsDirectory: `out/test/${kind}/coverage/typescript`,
        reporter: ["text-summary", "html", "json-summary", "json"],
        thresholds: gates,
      },
    },
  };
}

// The unit tests: one run for every package. A test sits next to the code it
// tests.
export default defineConfig({
  resolve: { alias: ourPackages },
  test: {
    include: ["packages/ts/*/src/**/*.test.{ts,tsx}"],
    exclude: [
      "**/*.integration.test.ts",
      "**/*.system.test.ts",
      "**/node_modules/**",
    ],
    // The second report says how long each test file took.
    reporters: [
      "default",
      ["json", { outputFile: "out/test/unit/results/vitest.json" }],
    ],
    // `pnpm test:unit:coverage` turns this on. It counts the lines and
    // branches the unit tests run.
    coverage: {
      provider: "v8",
      include: ["packages/ts/*/src/**/*.{ts,tsx}"],
      exclude: notShipped,
      reportsDirectory: "out/test/unit/coverage/typescript",
      reporter: ["text-summary", "html", "json-summary", "json"],
      // The gate is on rings 1 and 2, which unit tests are for. 80 is the
      // target for unit tests: between what Google's guideline calls
      // commendable (75) and exemplary (90). It does not go higher.
      thresholds: {
        "packages/ts/*/src/{services,types,utils}/**": {
          lines: 80,
          branches: 80,
        },
      },
    },
  },
});

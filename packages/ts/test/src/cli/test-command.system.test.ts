import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testCommand } from "./test-command.ts";

const home = process.cwd();
let root: string;
let tools: string;
let log: string;

// A fake program: records its name, its arguments, the Hegel profile and the
// coverage data file it was given. It fails when its arguments contain the
// word in FAIL_AT, exits as pytest does when it finds no test when they
// contain the word in NO_TESTS_AT, and as a shell does for a command it
// cannot find when they contain the word in MISSING.
function fake(name: string): void {
  const file = join(tools, name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const profile = process.env.HEGEL_DEFAULT_PROFILE;
const data = process.env.COVERAGE_FILE;
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify([${JSON.stringify(name)}, ...args, ...(profile ? ["profile " + profile] : []), ...(data ? ["data " + data] : [])]) + "\\n");
if (args.includes(process.env.MISSING)) process.exit(127);
if (args.includes(process.env.NO_TESTS_AT)) process.exit(5);
process.exit(args.includes(process.env.FAIL_AT) ? 3 : 0);
`,
  );
  chmodSync(file, 0o755);
}

/** Mark dev dependencies as installed in the repository. */
function install(...names: readonly string[]): void {
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  for (const name of names)
    writeFileSync(join(root, "node_modules", ".bin", name), "");
}

// A kind the repository has no test of yet passes.
const noTests = "--passWithNoTests";

interface Result {
  readonly status: number;
  readonly stderr: string;
  readonly calls: readonly (readonly string[])[];
}

/** `factory test <args>` in a directory below the repository's root. */
function test(
  args: readonly string[],
  failAt = "nothing",
  missing = "nothing",
  noTestsAt = "nothing",
): Result {
  writeFileSync(log, "");
  // Only Git and the fake programs.
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  });
  vi.stubEnv("PATH", `${tools}:${dirname(git.trim())}`);
  vi.stubEnv("TEST_LOG", log);
  vi.stubEnv("FAIL_AT", failAt);
  vi.stubEnv("MISSING", missing);
  vi.stubEnv("NO_TESTS_AT", noTestsAt);
  vi.stubEnv("COVERAGE_FILE", undefined);
  vi.stubEnv("HEGEL_DEFAULT_PROFILE", undefined);
  const print = vi.spyOn(console, "log").mockImplementation(() => {});
  let status = 0;
  let stderr = "";
  try {
    testCommand
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
      .parse(args, { from: "user" });
  } catch (error) {
    const code = (error as { exitCode?: unknown }).exitCode;
    status = typeof code === "number" && code !== 0 ? code : 1;
    stderr = error instanceof Error ? error.message : String(error);
  } finally {
    print.mockRestore();
    vi.unstubAllEnvs();
  }
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as string[]);
  return { status, stderr, calls };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-test-command-"));
  tools = join(root, ".tools");
  log = join(root, ".log");
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(tools);
  mkdirSync(join(root, "sub"));
  fake("pnpm");
  process.chdir(join(root, "sub"));
});

afterEach(() => {
  process.chdir(home);
  rmSync(root, { recursive: true, force: true });
});

it("runs every kind of test with the repository's Vitest, each from its own config file", () => {
  install("vitest");
  const result = test([]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls).toEqual([
    ["pnpm", "exec", "vitest", "run", noTests],
    [
      "pnpm",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.integration.config.ts",
      noTests,
    ],
    [
      "pnpm",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.system.config.ts",
      noTests,
    ],
  ]);
});

it("runs one kind, and with --coverage also all of them together", () => {
  install("vitest");
  expect(test(["system"]).calls).toEqual([
    [
      "pnpm",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.system.config.ts",
      noTests,
    ],
  ]);
  const coverage = test(["--coverage"]);
  expect(coverage.calls).toHaveLength(4);
  expect(coverage.calls[0]).toEqual([
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--coverage",
    noTests,
  ]);
  expect(coverage.calls[3]).toEqual([
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--config",
    "vitest.all.config.ts",
    "--coverage",
    noTests,
  ]);
});

it("stops at the first kind that fails, with Vitest's exit code", () => {
  install("vitest");
  const result = test([], "vitest.integration.config.ts");
  expect(result.status).toBe(3);
  expect(result.stderr).toBe("vitest failed");
  expect(result.calls).toHaveLength(2);
});

it("runs the unit mutation tests with Stryker, on inputs that do not change between runs", () => {
  install("stryker");
  expect(test(["unit", "--mutation"]).calls).toEqual([
    ["pnpm", "exec", "stryker", "run", "profile ci"],
  ]);
});

it("runs every other mutation test only inside a sandbox", () => {
  install("stryker");
  const without = test(["system", "--mutation"]);
  expect(without.status).toBe(1);
  expect(without.stderr).toContain("bwrap (Bubblewrap) is not installed");
  expect(without.calls).toEqual([]);
  fake("bwrap");
  const result = test(["system", "--mutation"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls).toHaveLength(1);
  const [call = []] = result.calls;
  expect(call[0]).toBe("bwrap");
  // The whole disk is read-only, and the network is gone.
  expect(call.slice(1, 4)).toEqual(["--ro-bind", "/", "/"]);
  expect(call).toContain("--unshare-net");
  expect(call.slice(call.indexOf("--") + 1)).toEqual([
    "pnpm",
    "exec",
    "stryker",
    "run",
    "stryker.system.config.json",
    "profile ci",
  ]);
});

it("names the dev dependency the repository has not installed", () => {
  const result = test(["unit"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    "vitest is not installed; add it to the root package.json's devDependencies",
  );
  expect(result.calls).toEqual([]);
});

it("refuses a kind it does not know, two modes at once, and all without a measure", () => {
  install("vitest", "stryker");
  expect(test(["smoke"]).stderr).toContain(
    "expected one of unit, integration, system, all, e2e",
  );
  expect(test(["--coverage", "--mutation"]).stderr).toContain("pass one");
  expect(test(["all"]).stderr).toContain("needs --coverage or --mutation");
  expect(test(["all"]).calls).toEqual([]);
});

it("runs the E2E tools a repository has set up, and only when asked for e2e", () => {
  install("vitest", "playwright");
  const none = test(["e2e"]);
  expect(none.status).toBe(1);
  expect(none.stderr).toBe("this repository has set up no E2E tool");
  writeFileSync(join(root, "playwright.config.ts"), "");
  writeFileSync(join(root, "vitest.e2e.config.ts"), "");
  mkdirSync(join(root, "apps/ts/web/tests/bombadil"), { recursive: true });
  const result = test(["e2e"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls).toEqual([
    [
      "pnpm",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.e2e.config.ts",
      "--project",
      "bombadil",
    ],
    ["pnpm", "exec", "playwright", "test"],
  ]);
  expect(test(["e2e", "--tool", "playwright"]).calls).toEqual([
    ["pnpm", "exec", "playwright", "test"],
  ]);
  expect(test(["e2e", "--tool", "schemathesis"]).stderr).toBe(
    "this repository has not set up schemathesis",
  );
  expect(test(["e2e", "--tool", "cypress"]).stderr).toContain(
    "expected one of bombadil, schemathesis, playwright",
  );
  expect(test(["e2e", "--mutation"]).stderr).toContain(
    "e2e has no mutation run",
  );
  // No kind: the three kinds that call code, and no E2E tool.
  expect(test([]).calls).toHaveLength(3);
});

/** Make the repository one that has Python, with one package to mutate. */
function addPython(): void {
  writeFileSync(
    join(root, "pyproject.toml"),
    "[tool.factory.test]\nsystem-coverage = 65\nunit-mutation = 75\n",
  );
  // The package's code is one job.
  const jobs = join(root, "packages/py/shop/src/acme_shop/jobs");
  mkdirSync(jobs, { recursive: true });
  writeFileSync(join(jobs, "restock_job.py"), "");
  writeFileSync(
    join(root, "packages/py/shop/pyproject.toml"),
    '[tool.mutmut]\nsource_paths = ["src"]\n',
  );
  fake("uv");
}

/** What mutmut exports for the package after a run. */
function exportMutmut(killed: number, survived: number): void {
  const folder = join(root, "out/test/unit/mutation/python/shop");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "mutmut-cicd-stats.json"),
    JSON.stringify({ killed, survived, timeout: 0, no_tests: 0 }),
  );
}

/**
 * The Python runs among the calls: the tool and its arguments, after the
 * folder uv was told to run in, without the program that starts the tool.
 */
function pythonCalls(calls: Result["calls"]): string[] {
  return calls
    .filter(([program]) => program === "uv")
    .map((call) => {
      const start = call.indexOf("-c");
      expect(call.slice(1, 3)).toEqual(["run", "--all-packages"]);
      expect(call[start - 1]).toBe("python");
      const directory = call.slice(3, start - 1);
      return [...directory, ...call.slice(start + 2)].join(" ");
    });
}

it("runs no Python in a repository without a root pyproject.toml", () => {
  install("vitest");
  fake("uv");
  expect(pythonCalls(test(["unit"]).calls)).toEqual([]);
});

it("runs a repository's Python tests after its TypeScript ones, from the uv workspace", () => {
  install("vitest");
  addPython();
  const result = test([]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls.map(([program]) => program)).toEqual([
    "pnpm",
    "uv",
    "pnpm",
    "uv",
    "pnpm",
    "uv",
  ]);
  expect(pythonCalls(result.calls)).toEqual([
    "pytest",
    "pytest --junitxml=out/test/integration/results/pytest.xml -m integration",
    "pytest --junitxml=out/test/system/results/pytest.xml -m system",
  ]);
});

it("measures Python coverage into the kind's own file, against the gate pyproject.toml gives", () => {
  install("vitest");
  addPython();
  const result = test(["system", "--coverage"]);
  expect(result.status, result.stderr).toBe(0);
  const data = "data out/test/system/coverage/python/.coverage";
  expect(pythonCalls(result.calls)).toEqual([
    `coverage run -m pytest --junitxml=out/test/system/results/pytest.xml -m system ${data}`,
    `coverage html --include=*/jobs/*,*/cli/* --fail-under=0 -d out/test/system/coverage/python ${data}`,
    `coverage json --include=*/jobs/*,*/cli/* --fail-under=0 -o out/test/system/coverage/python/coverage.json ${data}`,
    `coverage report --include=*/jobs/*,*/cli/* --fail-under=65 ${data}`,
  ]);
});

it("stops at a Python run that fails, under the tool's own name", () => {
  install("vitest");
  addPython();
  const result = test([], "integration");
  expect(result.status).toBe(3);
  expect(result.stderr).toBe("pytest failed");
  // Unit in both languages, then integration in both.
  expect(result.calls).toHaveLength(4);
});

it("goes on when a repository has no Python test of a kind yet", () => {
  install("vitest");
  addPython();
  // pytest exits with 5 when no test has the marker.
  const result = test([], "nothing", "nothing", "integration");
  expect(result.status, result.stderr).toBe(0);
  expect(pythonCalls(result.calls)).toHaveLength(3);
  // Vitest takes --passWithNoTests instead: the same exit from it fails.
  const vitest = test([], "nothing", "nothing", "vitest.system.config.ts");
  expect(vitest.status).toBe(5);
  expect(vitest.stderr).toBe("vitest failed");
});

it("reports no Python coverage for a kind the repository has no Python code of", () => {
  install("vitest");
  addPython();
  // The package has a job and no adapter.
  const result = test(["integration", "--coverage"]);
  expect(result.status, result.stderr).toBe(0);
  expect(pythonCalls(result.calls)).toEqual([
    "coverage run -m pytest --junitxml=out/test/integration/results/pytest.xml -m integration data out/test/integration/coverage/python/.coverage",
  ]);
});

it("starts no mutation run for a kind whose config file names no file to change", () => {
  install("stryker");
  fake("bwrap");
  const config = (name: string, mutate: readonly string[]) => {
    writeFileSync(join(root, name), JSON.stringify({ mutate }));
  };
  mkdirSync(join(root, "packages/ts/shop/src/services"), { recursive: true });
  writeFileSync(join(root, "packages/ts/shop/src/services/add.ts"), "");
  writeFileSync(join(root, "packages/ts/shop/src/services/add.test.ts"), "");
  config("stryker.config.json", [
    "packages/ts/*/src/services/**/*.ts",
    "!**/*.test.ts",
  ]);
  // No package has an adapter, and the only job is a test.
  config("stryker.integration.config.json", [
    "packages/ts/*/src/adapters/**/*.ts",
  ]);
  config("stryker.system.config.json", [
    "packages/ts/*/src/services/**/*.ts",
    "!**/add.*",
  ]);
  // No stryker.all.config.json: Stryker says so itself.
  const result = test(["--mutation"]);
  expect(result.status, result.stderr).toBe(0);
  expect(
    result.calls.map((call) => call.slice(call.indexOf("stryker") + 1)),
  ).toEqual([
    ["run", "profile ci"],
    ["run", "stryker.all.config.json", "profile ci"],
  ]);
});

it("runs mutmut in each package set up for it and holds the score to the repository's gate", () => {
  install("stryker");
  addPython();
  exportMutmut(3, 1);
  const passed = test(["unit", "--mutation"]);
  expect(passed.status, passed.stderr).toBe(0);
  expect(pythonCalls(passed.calls)).toEqual([
    "--directory packages/py/shop mutmut run profile ci",
    "--directory packages/py/shop mutmut export-cicd-stats profile ci",
  ]);
  exportMutmut(2, 2);
  const below = test(["unit", "--mutation"]);
  expect(below.status).toBe(1);
  expect(below.stderr).toBe("Python mutation score 50% is below 75%");
  // No other kind has Python mutation tests.
  fake("bwrap");
  expect(pythonCalls(test(["system", "--mutation"]).calls)).toEqual([]);
});

it("names what a repository with Python has not installed", () => {
  install("vitest");
  addPython();
  const tool = test(["unit"], "nothing", "pytest");
  expect(tool.status).toBe(1);
  expect(tool.stderr).toBe(
    "pytest is not installed; add factory-python to the dev dependencies of the root pyproject.toml",
  );
  rmSync(join(tools, "uv"));
  expect(test(["unit"]).stderr).toBe(
    "uv is not installed; Factory's dev shell has it",
  );
});

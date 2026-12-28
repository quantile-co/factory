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

// A fake program: records its name, its arguments and the Hegel profile it
// was given, and exits with FAIL_AT when its arguments contain that word.
function fake(name: string): void {
  const file = join(tools, name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const profile = process.env.HEGEL_DEFAULT_PROFILE;
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify([${JSON.stringify(name)}, ...args, ...(profile ? ["profile " + profile] : [])]) + "\\n");
process.exit(args.includes(process.env.FAIL_AT) ? 5 : 0);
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

interface Result {
  readonly status: number;
  readonly stderr: string;
  readonly calls: readonly (readonly string[])[];
}

/** `factory test <args>` in a directory below the repository's root. */
function test(args: readonly string[], failAt = "nothing"): Result {
  writeFileSync(log, "");
  // Only Git and the fake programs.
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  });
  vi.stubEnv("PATH", `${tools}:${dirname(git.trim())}`);
  vi.stubEnv("TEST_LOG", log);
  vi.stubEnv("FAIL_AT", failAt);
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
    ["pnpm", "exec", "vitest", "run"],
    [
      "pnpm",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.integration.config.ts",
    ],
    ["pnpm", "exec", "vitest", "run", "--config", "vitest.system.config.ts"],
  ]);
});

it("runs one kind, and with --coverage also all of them together", () => {
  install("vitest");
  expect(test(["system"]).calls).toEqual([
    ["pnpm", "exec", "vitest", "run", "--config", "vitest.system.config.ts"],
  ]);
  const coverage = test(["--coverage"]);
  expect(coverage.calls).toHaveLength(4);
  expect(coverage.calls[0]).toEqual([
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--coverage",
  ]);
  expect(coverage.calls[3]).toEqual([
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--config",
    "vitest.all.config.ts",
    "--coverage",
  ]);
});

it("stops at the first kind that fails, with Vitest's exit code", () => {
  install("vitest");
  const result = test([], "vitest.integration.config.ts");
  expect(result.status).toBe(5);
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
  expect(test(["e2e"]).stderr).toContain(
    "expected one of unit, integration, system, all",
  );
  expect(test(["--coverage", "--mutation"]).stderr).toContain("pass one");
  expect(test(["all"]).stderr).toContain("needs --coverage or --mutation");
  expect(test(["all"]).calls).toEqual([]);
});

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildCommand } from "./build-command.ts";

const home = process.cwd();
let root: string;
let tools: string;
let log: string;

// A fake program: records its name and its arguments, without the Python
// code `uv run python -c` was given, and then does `then`.
function fake(name: string, then = ""): void {
  const file = join(tools, name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const zlib = require("node:zlib");
const args = process.argv.slice(2);
const shown = args.filter((arg, index) => arg !== "-c" && args[index - 1] !== "-c");
fs.appendFileSync(process.env.BUILD_LOG, JSON.stringify([${JSON.stringify(name)}, ...shown]) + "\\n");
${then}
`,
  );
  chmodSync(file, 0o755);
}

// ccsh writes a map where -o says. Only the merged one is read back.
const ccsh = `const map = { lenses: { metrics: { attributeTypes: { rloc: "absolute" }, attributeDescriptors: {} } } };
fs.writeFileSync(args[args.indexOf("-o") + 1], zlib.gzipSync(JSON.stringify(map)));`;

// Dependency Cruiser's report, through pnpm: one file that nothing imports.
const pnpm = `console.log(JSON.stringify({ modules: [{ source: "packages/ts/one/src/services/add.ts", dependents: [], dependencies: [] }] }));`;

const qlty = `console.log(args[0] === "metrics"
  ? JSON.stringify({ stats: [{ path: "packages/ts/one/src/services/add.ts", kind: "COMPONENT_TYPE_FILE", functions: 1 }] })
  : JSON.stringify({ runs: [{ results: [] }] }));`;

// Factory's Python through uv: UV_STATUS when it is set, and otherwise what
// each module prints. A measuring module prints a list of rows, and a
// the generator the files it changed: here one of the two, and none with
// --check.
const uv = `if (process.env.UV_STATUS) process.exit(Number(process.env.UV_STATUS));
const name = shown[3].split(".").at(-1);
if (name === "measure_imports") console.log(JSON.stringify([{ path: "packages/py/one/src/one/main.py", import_dependents: 2 }]));
else if (name.startsWith("measure_")) console.log("[]");
else if (name === "generate_config" && !shown.includes("--check")) console.log("ruff.toml");`;

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const read = (path: string): string => readFileSync(join(root, path), "utf8");

/** Mark dev dependencies as installed in the repository. */
function install(...names: readonly string[]): void {
  for (const name of names) write(`node_modules/.bin/${name}`, "");
}

interface Result {
  readonly status: number;
  readonly stderr: string;
  readonly stdout: string;
  readonly calls: readonly (readonly string[])[];
}

/** `factory build <args>` in a directory below the repository's root. */
function build(
  args: readonly string[],
  environment: Readonly<Record<string, string>> = {},
): Result {
  writeFileSync(log, "");
  // Only Git and the fake programs.
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  });
  vi.stubEnv("PATH", `${tools}:${dirname(git.trim())}`);
  vi.stubEnv("BUILD_LOG", log);
  for (const [name, value] of Object.entries(environment))
    vi.stubEnv(name, value);
  const lines: string[] = [];
  const print = vi.spyOn(console, "log").mockImplementation((line) => {
    lines.push(String(line));
  });
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((text) => {
      lines.push(String(text).trimEnd());
      return true;
    });
  let status = 0;
  let stderr = "";
  try {
    buildCommand
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
      .parse(args, { from: "user" });
  } catch (error) {
    const code = (error as { exitCode?: unknown }).exitCode;
    status = typeof code === "number" && code !== 0 ? code : 1;
    stderr = error instanceof Error ? error.message : String(error);
  } finally {
    print.mockRestore();
    stdout.mockRestore();
    vi.unstubAllEnvs();
  }
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as string[]);
  return { status, stderr, stdout: lines.join("\n"), calls };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-build-command-"));
  tools = join(root, ".tools");
  log = join(root, ".log");
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(tools);
  write("packages/ts/one/package.json", '{ "name": "@org/one" }');
  write(
    "packages/ts/one/src/services/add.ts",
    "export const add = (one: number, other: number): number => one + other;\n",
  );
  process.chdir(join(root, "packages/ts"));
});

afterEach(() => {
  process.chdir(home);
  rmSync(root, { recursive: true, force: true });
});

const python = (name: string, ...args: readonly string[]): string[] => [
  "uv",
  "run",
  "--all-packages",
  "python",
  `factory_build.cli.${name}`,
  ...args,
];

it("writes one path alias for each TypeScript package, and with --check only compares", () => {
  const stale = build(["config", "--check"]);
  expect(stale.status).toBe(1);
  expect(stale.stderr).toBe(
    "tsconfig.paths.json is out of date. Run: factory build config",
  );
  expect(existsSync(join(root, "tsconfig.paths.json"))).toBe(false);

  expect(build(["config"]).status).toBe(0);
  expect(read("tsconfig.paths.json")).toContain(
    '"@org/one/*": ["./packages/ts/one/src/*"]',
  );
  expect(build(["config", "--check"]).status).toBe(0);

  write("packages/ts/two/package.json", '{ "name": "@org/two" }');
  expect(build(["config", "--check"]).status).toBe(1);
  // A repository without Python starts no Python at all.
  expect(stale.calls).toEqual([]);
});

it("has Factory's Python write the lists of a repository with Python, and Taplo format what changed", () => {
  write("pyproject.toml", "");
  fake("uv", uv);
  fake("taplo");
  const written = build(["config"]);
  expect(written.status, written.stderr).toBe(0);
  expect(written.calls).toEqual([
    python("generate_config"),
    ["taplo", "format", "ruff.toml"],
  ]);
  // The repository's own Taplo settings decide the layout.
  write("taplo.toml", "");
  expect(build(["config"]).calls.at(-1)).toEqual([
    "taplo",
    "format",
    "--config",
    "taplo.toml",
    "ruff.toml",
  ]);
  const checked = build(["config", "--check"]);
  expect(checked.calls).toEqual([python("generate_config", "--check")]);
  // A list that is out of date fails under the name of Factory's Python.
  const stale = build(["config", "--check"], { UV_STATUS: "1" });
  expect(stale.status).toBe(1);
  expect(stale.stderr).toBe("factory_build failed");
});

it("says where uv and Factory's Python come from when the repository lacks them", () => {
  write("pyproject.toml", "");
  expect(build(["config"]).stderr).toBe(
    "uv is not installed; Factory's dev shell has it",
  );
  fake("uv", uv);
  expect(build(["config"], { UV_STATUS: "127" }).stderr).toBe(
    "factory-python is not installed; add it to the dev dependencies of the root pyproject.toml",
  );
});

it("builds one CodeCharta map from every tool's numbers", () => {
  fake("ccsh", ccsh);
  fake("pnpm", pnpm);
  fake("qlty", qlty);
  fake("uv", uv);
  install("depcruise");
  // The compiler's built-in types come from the repository's TypeScript.
  symlinkSync(
    join(home, "node_modules/typescript"),
    join(root, "node_modules/typescript"),
  );
  write("tsconfig.base.json", '{ "compilerOptions": { "strict": true } }');
  write("pyproject.toml", "");

  const result = build(["codecharta"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls.map((call) => call.slice(0, 2).join(" "))).toEqual([
    "ccsh analyse",
    "ccsh domainlanguageparser",
    "pnpm exec",
    "uv run",
    "ccsh csvimport",
    "qlty metrics",
    "qlty smells",
    "ccsh csvimport",
    "uv run",
    "ccsh csvimport",
    "uv run",
    "uv run",
    "ccsh csvimport",
    "ccsh merge",
  ]);
  expect(result.calls.at(-1)).toEqual([
    "ccsh",
    "merge",
    ".codecharta/code.cc.json.gz",
    ".codecharta/words.cc.json.gz",
    ".codecharta/imports.cc.json.gz",
    ".codecharta/qlty.cc.json.gz",
    ".codecharta/syntax.cc.json.gz",
    ".codecharta/typed.cc.json.gz",
    "-o",
    ".codecharta/map.cc.json.gz",
  ]);
  // Both languages in one table, and the compiler read our file.
  expect(read(".codecharta/imports.csv").split("\n").slice(1, 3)).toEqual([
    "packages/ts/one/src/services/add.ts,0,0,0,0,0",
    "packages/py/one/src/one/main.py,2,,,,",
  ]);
  expect(read(".codecharta/typed.csv")).toContain(
    "packages/ts/one/src/services/add.ts,",
  );
  // A table without rows is written and not merged.
  expect(read(".codecharta/types.csv")).toBe("path\n");
  // The map says what our columns mean, and the saved views are beside it.
  const map = JSON.parse(
    gunzipSync(readFileSync(join(root, ".codecharta/map.cc.json.gz"))).toString(
      "utf8",
    ),
  ) as { lenses: { metrics: { attributeTypes: Record<string, string> } } };
  expect(map.lenses.metrics.attributeTypes).toMatchObject({
    import_instability: "relative",
    rloc: "absolute",
  });
  expect(existsSync(join(root, ".codecharta/scenarios"))).toBe(true);
  expect(result.stdout).toContain(
    "Import numbers for 1 TypeScript files and 1 Python files.",
  );
  expect(result.stdout).toContain("The map is .codecharta/map.cc.json.gz.");

  // The next run keeps this map to compare with.
  expect(existsSync(join(root, ".codecharta/previous.cc.json.gz"))).toBe(false);
  expect(build(["codecharta"]).status).toBe(0);
  expect(existsSync(join(root, ".codecharta/previous.cc.json.gz"))).toBe(true);
}, 30_000);

it("says where each tool of the map comes from when it is missing", () => {
  expect(build(["codecharta"]).stderr).toBe(
    "CodeCharta's ccsh is not installed; Factory's dev shell has it",
  );
  fake("ccsh", ccsh);
  expect(build(["codecharta"]).stderr).toBe(
    "depcruise is not installed; add dependency-cruiser to the root package.json's devDependencies",
  );
  fake("pnpm", pnpm);
  install("depcruise");
  expect(build(["codecharta"]).stderr).toBe(
    "qlty is not installed; Factory's dev shell has it",
  );
  fake("qlty", qlty);
  expect(build(["codecharta"]).stderr).toBe(
    "typescript is not installed; add it to the root package.json's devDependencies",
  );
}, 30_000);

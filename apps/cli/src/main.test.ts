import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const bin = fileURLToPath(new URL("main.ts", import.meta.url));
// The test runs from a temporary repository, which cannot resolve tsx or
// find the tsconfig that maps #shared/* itself.
const tsx = import.meta.resolve("tsx");
const tsconfig = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
let root: string;
let tools: string;
let log: string;

// Each fake tool records its name and arguments and exits with FAIL_<TOOL>.
function fake(name: string): void {
  const path = join(tools, name);
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.REPO_LOG, JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]) + "\\n");
process.exit(Number(process.env["FAIL_" + ${JSON.stringify(name)}.replace(/-/g, "_").toUpperCase()] ?? 0));
`,
  );
  chmodSync(path, 0o755);
}

function write(file: string, contents: string): void {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), contents);
}

function repo(
  args: string[],
  env: NodeJS.ProcessEnv = {},
  path = `${tools}:${process.env.PATH}`,
) {
  writeFileSync(log, "");
  const result = spawnSync(process.execPath, ["--import", tsx, bin, ...args], {
    cwd: join(root, "sub"),
    encoding: "utf8",
    env: {
      ...process.env,
      ...env,
      PATH: path,
      REPO_LOG: log,
      TSX_TSCONFIG_PATH: tsconfig,
    },
  });
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as string[]);
  return { ...result, calls, tools: calls.map(([tool]) => tool) };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-repo-"));
  tools = join(root, ".tools");
  log = join(root, ".log");
  execFileSync("git", ["init", "-q"], { cwd: root });
  write(".gitignore", ".tools/\n.log\n");
  write("sub/.keep", "");
  for (const tool of [
    "nixfmt",
    "shellcheck",
    "shfmt",
    "markdownlint-cli2",
    "yamllint",
    "taplo",
    "pnpm",
    "factory-files",
  ]) {
    mkdirSync(tools, { recursive: true });
    fake(tool);
  }
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("runs only the checks whose config files exist, on Git-selected regular files", () => {
  write("default.nix", "{ }\n");
  write("ignored.nix", "{ }\n");
  write(".gitignore", ".tools/\n.log\nignored.nix\n");
  write(".shellcheckrc", "");
  write("run.sh", "echo\n");
  write("tool", "#!/usr/bin/env bash\necho\n");
  write("notes.txt", "#!/usr/bin/env python3\n");
  write(".envrc", "#!/usr/bin/env bash\nuse flake\n");
  symlinkSync("run.sh", join(root, "linked.sh"));
  write("README.md", "# Hi\n");
  const result = repo(["check"]);
  expect(result.status, result.stderr).toBe(0);
  // No .markdownlint-cli2.jsonc, .editorconfig, .yamllint.yaml or taplo.toml.
  expect(result.tools).toEqual(["nixfmt", "shellcheck"]);
  expect(result.calls[0]).toEqual(["nixfmt", "--check", "default.nix"]);
  expect(result.calls[1].slice(0, 3)).toEqual([
    "shellcheck",
    "--rcfile",
    ".shellcheckrc",
  ]);
  expect(result.calls[1].slice(4).sort()).toEqual(["run.sh", "tool"]);
});

it("stops at the first failing check with its exit code", () => {
  write("default.nix", "{ }\n");
  write(".shellcheckrc", "");
  write("run.sh", "echo\n");
  const result = repo(["check"], { FAIL_NIXFMT: "3" });
  expect(result.status).toBe(3);
  expect(result.tools).toEqual(["nixfmt"]);
});

it("replaces one task's default selection with pathspecs and skips named tasks", () => {
  write("default.nix", "{ }\n");
  write(".markdownlint-cli2.jsonc", "{}\n");
  write("README.md", "# Hi\n");
  write("AGENTS.md", "# Agents\n");
  write("docs/guide.md", "# Guide\n");
  const only = repo([
    "check",
    "--only",
    "markdown",
    "*.md",
    ":(exclude)AGENTS.md",
  ]);
  expect(only.status, only.stderr).toBe(0);
  expect(only.calls).toEqual([
    [
      "markdownlint-cli2",
      "--no-globs",
      "--config",
      ".markdownlint-cli2.jsonc",
      ":README.md",
      ":docs/guide.md",
    ],
  ]);
  expect(repo(["check", "--skip", "nixfmt"]).tools).toEqual([
    "markdownlint-cli2",
  ]);
  const unknown = repo(["check", "--skip", "nixfmtt"]);
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toContain("'nixfmtt' is invalid. expected one of");
  expect(unknown.calls).toEqual([]);
  const pathsWithoutTask = repo(["check", "README.md"]);
  expect(pathsWithoutTask.status).not.toBe(0);
  expect(pathsWithoutTask.calls).toEqual([]);
});

it("names the task to skip when its tool is not installed", () => {
  write(".yamllint.yaml", "extends: default\n");
  write("a.yaml", "a: 1\n");
  rmSync(join(tools, "yamllint"));
  // Only Git and the fake tools; the dev shell has a real yamllint.
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  });
  const result = repo(["check"], {}, `${tools}:${dirname(git.trim())}`);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("yamllint is not installed");
  expect(result.stderr).toContain("--skip yamllint");
});

it("fixes tracked files only and ends each tracked text file in one newline", () => {
  write(".editorconfig", "root = true\n");
  write(".editorconfig-checker.json", '{ "Exclude": ["^vendor/"] }\n');
  write("short.txt", "no newline");
  write("long.txt", "extra\r\n\r\n\r\n");
  write("vendor/keep.txt", "untouched");
  write("empty.txt", "");
  write("image.bin", "\u0000\u0001");
  write("tracked.sh", "echo\n");
  execFileSync("git", ["add", "."], { cwd: root });
  write("untracked.sh", "echo\n");
  write("untracked.txt", "no newline");
  const result = repo(["fix"]);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(root, "short.txt"), "utf8")).toBe("no newline\n");
  expect(readFileSync(join(root, "long.txt"), "utf8")).toBe("extra\r\n");
  expect(readFileSync(join(root, "vendor/keep.txt"), "utf8")).toBe("untouched");
  expect(readFileSync(join(root, "empty.txt"), "utf8")).toBe("");
  expect(readFileSync(join(root, "image.bin"), "utf8")).toBe("\u0000\u0001");
  expect(readFileSync(join(root, "untracked.txt"), "utf8")).toBe("no newline");
  expect(result.calls).toContainEqual(["shfmt", "-w", "--", "tracked.sh"]);
});

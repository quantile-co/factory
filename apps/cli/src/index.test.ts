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

const bin = fileURLToPath(new URL("index.ts", import.meta.url));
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
  root = mkdtempSync(join(tmpdir(), "factory-cli-"));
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

function commit(message: string): void {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      message,
    ],
    { cwd: root },
  );
}

it("checks only the commit messages a push would send", () => {
  write(".cz.toml", "");
  commit("old: pushed already");
  const remote = join(root, ".tools", "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: root });
  execFileSync("git", ["push", "-q", "origin", "HEAD:refs/heads/main"], {
    cwd: root,
  });
  fake("cz");
  commit("feat: first");
  commit("second");
  const result = repo(["check", "--only", "commitizen"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls.map((call) => call.at(-1)?.trim())).toEqual([
    "second",
    "feat: first",
  ]);
});

it("refuses shallow history and scans a copy of the working tree for secrets", () => {
  write(".gitleaks.toml", "");
  write("tracked.txt", "tracked\n");
  write("untracked.txt", "untracked\n");
  write(".gitignore", ".tools/\n.log\nignored.txt\n");
  write("ignored.txt", "ignored\n");
  symlinkSync("/etc/hostname", join(root, "linked.txt"));
  execFileSync("git", ["add", "tracked.txt", ".gitignore"], { cwd: root });
  commit("chore: initial");
  // The fake lists the snapshot it scans, so the test can check its contents.
  writeFileSync(
    join(tools, "gitleaks"),
    `#!/bin/sh
printf '%s\\n' "$(printf '%s ' "gitleaks" "$@")" >> "$REPO_LOG.raw"
for last; do :; done
if [ "$1" = dir ]; then (cd "$last" && find . -type f -o -type l | sort) >> "$REPO_LOG.raw"; fi
printf '["gitleaks","%s"]\\n' "$1" >> "$REPO_LOG"
`,
  );
  chmodSync(join(tools, "gitleaks"), 0o755);
  const result = repo(["check", "--only", "gitleaks"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.calls).toEqual([
    ["gitleaks", "git"],
    ["gitleaks", "dir"],
  ]);
  const scanned = readFileSync(`${log}.raw`, "utf8");
  expect(scanned).toContain("./tracked.txt");
  expect(scanned).toContain("./untracked.txt");
  expect(scanned).not.toContain("ignored.txt");
  expect(scanned).not.toContain("linked.txt");
  writeFileSync(
    join(root, ".git", "shallow"),
    `${execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" })}`,
  );
  const shallow = repo(["check", "--only", "gitleaks"]);
  expect(shallow.status).not.toBe(0);
  expect(shallow.stderr).toContain("unshallow");
  expect(shallow.calls).toEqual([]);
});

it("rejects GitHub links that name a branch, not a commit", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  // Built from parts so this file passes the check it tests.
  const github = ["github", "com/o/r"].join(".");
  write("pinned.md", `https://${github}/blob/${sha}/a.ts\n`);
  write(".semgrep/packs/upstream.yaml", `https://${github}/blob/main/x\n`);
  execFileSync("git", ["add", "."], { cwd: root });
  expect(repo(["check", "--only", "permalinks"]).status).toBe(0);
  write("moving.md", `see https://${github}/tree/main/docs\n`);
  execFileSync("git", ["add", "moving.md"], { cwd: root });
  const result = repo(["check", "--only", "permalinks"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(`moving.md: ${github}/tree/main`);
  expect(result.stderr).not.toContain("upstream.yaml");
});

it("skips Go checks outside a module and fails on gofumpt's file list", () => {
  write("main.go", "package main\n");
  write("api.pb.go", "package main\n");
  writeFileSync(
    join(tools, "gofumpt"),
    `#!/bin/sh
printf '["gofumpt"%s]\\n' "$(for a; do printf ',"%s"' "$a"; done)" >> "$REPO_LOG"
echo "\${GOFUMPT_OUTPUT-}"
`,
  );
  chmodSync(join(tools, "gofumpt"), 0o755);
  expect(repo(["check", "--only", "gofumpt"]).calls).toEqual([]);
  write("go.mod", "module example.com/m\n");
  const clean = repo(["check", "--only", "gofumpt"]);
  expect(clean.status, clean.stderr).toBe(0);
  // Generated code is never reformatted.
  expect(clean.calls).toEqual([["gofumpt", "-extra", "-l", "--", "main.go"]]);
  const dirty = repo(["check", "--only", "gofumpt"], {
    GOFUMPT_OUTPUT: "main.go",
  });
  expect(dirty.status).not.toBe(0);
});

it("requires a compilation database entry for every C file clang-tidy checks", () => {
  write(".clang-tidy", "");
  write("a.c", "int a;\n");
  write("b.c", "int b;\n");
  write("vendor/c.c", "int c;\n");
  execFileSync("git", ["add", "a.c", "b.c", "vendor/c.c"], { cwd: root });
  fake("clang-tidy");
  const missing = repo(["check", "--only", "clang-tidy"]);
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("compile_commands.json");
  write(
    "compile_commands.json",
    JSON.stringify([{ directory: root, file: "a.c", command: "cc a.c" }]),
  );
  const partial = repo(["check", "--only", "clang-tidy"]);
  expect(partial.status).not.toBe(0);
  expect(partial.stderr).toContain("b.c");
  expect(partial.calls).toEqual([]);
  write(
    "compile_commands.json",
    JSON.stringify([
      { directory: root, file: "a.c", command: "cc a.c" },
      { directory: join(root, "sub"), file: "../b.c", command: "cc b.c" },
    ]),
  );
  const complete = repo(["check", "--only", "clang-tidy"]);
  expect(complete.status, complete.stderr).toBe(0);
  expect(complete.calls).toEqual([["clang-tidy", "-p", ".", "a.c", "b.c"]]);
});

it("runs OPA tests only when a policy has tests, and fails Conftest that evaluates nothing", () => {
  write("policy/deny.rego", "package main\n");
  write("data.json", "{}\n");
  fake("opa");
  expect(repo(["check", "--only", "opa"]).calls).toEqual([]);
  write("policy/deny_test.rego", "package main\n");
  // Only Rego files, so OPA never loads data.json as policy data.
  expect(repo(["check", "--only", "opa"]).calls).toEqual([
    [
      "opa",
      "test",
      "--fail-on-empty",
      "policy/deny.rego",
      "policy/deny_test.rego",
    ],
  ]);
  write("conftest.toml", 'policy = "policy"\n');
  writeFileSync(
    join(tools, "conftest"),
    `#!/bin/sh
printf '["conftest"]\\n' >> "$REPO_LOG"
echo "$CONFTEST_RESULTS"
`,
  );
  chmodSync(join(tools, "conftest"), 0o755);
  const none = repo(["check", "--only", "conftest", "data.json"], {
    CONFTEST_RESULTS: '[{"filename":"data.json","successes":0}]',
  });
  expect(none.status).not.toBe(0);
  expect(none.stderr).toContain("evaluated no policy rule");
  const evaluated = repo(["check", "--only", "conftest", "data.json"], {
    CONFTEST_RESULTS: '[{"filename":"data.json","successes":2}]',
  });
  expect(evaluated.status, evaluated.stderr).toBe(0);
});

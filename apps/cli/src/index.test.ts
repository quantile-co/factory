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

// The repository's factory.json, listing the checks it runs.
function list(...checks: string[]): void {
  write("factory.json", JSON.stringify({ check: checks }));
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
  ]) {
    mkdirSync(tools, { recursive: true });
    fake(tool);
  }
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("runs only the checks factory.json lists, with or without their config files", () => {
  write("default.nix", "{ }\n");
  write("ignored.nix", "{ }\n");
  write(".gitignore", ".tools/\n.log\nignored.nix\n");
  write("run.sh", "echo\n");
  write("tool", "#!/usr/bin/env bash\necho\n");
  write("notes.txt", "#!/usr/bin/env python3\n");
  write(".envrc", "#!/usr/bin/env bash\nuse flake\n");
  symlinkSync("run.sh", join(root, "linked.sh"));
  write("README.md", "# Hi\n");
  // A config file alone turns nothing on.
  write(".markdownlint-cli2.jsonc", "{}\n");
  list("shellcheck", "nixfmt");
  const result = repo(["check"]);
  expect(result.status, result.stderr).toBe(0);
  // Table order, not list order.
  expect(result.tools).toEqual(["nixfmt", "shellcheck"]);
  expect(result.calls[0]).toEqual(["nixfmt", "--check", "default.nix"]);
  // Without .shellcheckrc, ShellCheck runs on its own defaults.
  expect(result.calls[1].slice(0, 2)).toEqual(["shellcheck", "--"]);
  expect(result.calls[1].slice(2).sort()).toEqual(["run.sh", "tool"]);
  write(".shellcheckrc", "");
  expect(repo(["check"]).calls[1].slice(0, 3)).toEqual([
    "shellcheck",
    "--rcfile",
    ".shellcheckrc",
  ]);
});

it("needs a factory.json whose check list names known checks", () => {
  write("default.nix", "{ }\n");
  const missing = repo(["check"]);
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("factory.json");
  for (const config of [
    "not json",
    "[]",
    '{ "check": "nixfmt" }',
    '{ "checks": ["nixfmt"] }',
    '{ "check": ["nixfmtt"] }',
  ]) {
    write("factory.json", config);
    const invalid = repo(["check"]);
    expect(invalid.status, config).not.toBe(0);
    expect(invalid.calls, config).toEqual([]);
  }
  write("factory.json", '{ "check": ["nixfmtt"] }');
  expect(repo(["check"]).stderr).toContain("unknown checks nixfmtt");
  // check-squared belongs to the same file.
  write(
    "factory.json",
    '{ "check": ["nixfmt"], "check-squared": { "protectedPaths": [] } }',
  );
  expect(repo(["check"]).tools).toEqual(["nixfmt"]);
});

it("stops at the first failing check with its exit code", () => {
  write("default.nix", "{ }\n");
  write("run.sh", "echo\n");
  list("nixfmt", "shellcheck");
  const result = repo(["check"], { FAIL_NIXFMT: "3" });
  expect(result.status).toBe(3);
  expect(result.tools).toEqual(["nixfmt"]);
});

it("runs one listed check on pathspecs that replace its default selection", () => {
  write("default.nix", "{ }\n");
  write(".markdownlint-cli2.jsonc", "{}\n");
  write("README.md", "# Hi\n");
  write("AGENTS.md", "# Agents\n");
  write("docs/guide.md", "# Guide\n");
  list("nixfmt", "markdown");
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
  const unknown = repo(["check", "--only", "nixfmtt"]);
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toContain("'nixfmtt' is invalid. expected one of");
  expect(unknown.calls).toEqual([]);
  // --only cannot run a check the repository has not chosen.
  const unlisted = repo(["check", "--only", "yamllint"]);
  expect(unlisted.status).not.toBe(0);
  expect(unlisted.stderr).toContain("yamllint is not listed in factory.json");
  const pathsWithoutCheck = repo(["check", "README.md"]);
  expect(pathsWithoutCheck.status).not.toBe(0);
  expect(pathsWithoutCheck.calls).toEqual([]);
});

it("names the check to remove when its tool is not installed", () => {
  write("a.yaml", "a: 1\n");
  list("yamllint");
  rmSync(join(tools, "yamllint"));
  // Only Git and the fake tools; the dev shell has a real yamllint.
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  });
  const result = repo(["check"], {}, `${tools}:${dirname(git.trim())}`);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("yamllint is not installed");
  expect(result.stderr).toContain("remove yamllint from factory.json");
});

it("rejects invalid JSON and duplicate object keys, but not repeated keys in separate objects", () => {
  list("json");
  write(
    "ok.json",
    '{ "a": { "a": 1 }, "b": [{ "a": 1 }, { "a": 2 }], "c": "\\"a\\":" }\n',
  );
  write("tsconfig.json", "{ // comments allowed\n}\n");
  expect(repo(["check", "--only", "json"]).status).toBe(0);
  write("dup.json", '{ "a": 1, "b": { "c": 1, "c": 2 } }\n');
  write("bad.json", "{ a: 1 }\n");
  const result = repo(["check", "--only", "json"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('dup.json: duplicate key "c"');
  expect(result.stderr).toContain("bad.json:");
  expect(result.stderr).not.toContain("ok.json");
});

it("rejects large files, conflict markers, case conflicts, broken symlinks and executables without shebangs", () => {
  list(
    "large-files",
    "merge-conflicts",
    "case-conflicts",
    "symlinks",
    "shebangs",
  );
  write("small.txt", "x\n");
  write("big.bin", "x".repeat(1200 * 1024));
  write("lfs.bin", "x".repeat(1300 * 1024));
  write(".gitattributes", "lfs.bin filter=lfs\n");
  write("notes.md", "a line\n======= \n");
  write("script", "#!/bin/sh\n");
  chmodSync(join(root, "script"), 0o755);
  symlinkSync("small.txt", join(root, "link"));
  execFileSync("git", ["add", "."], { cwd: root });
  const clean = repo(["check"]);
  expect(clean.status, clean.stderr).toBe(0);
  write("huge.bin", "x".repeat(1200 * 1024 + 1));
  write("conflict.ts", "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> topic\n");
  write("Docs/a.md", "a\n");
  write("docs/b.md", "b\n");
  write("plain", "echo\n");
  chmodSync(join(root, "plain"), 0o755);
  symlinkSync("missing.txt", join(root, "dangling"));
  execFileSync("git", ["add", "."], { cwd: root });
  const failures = Object.fromEntries(
    [
      "large-files",
      "merge-conflicts",
      "case-conflicts",
      "symlinks",
      "shebangs",
    ].map((name) => [name, repo(["check", "--only", name])]),
  );
  for (const result of Object.values(failures))
    expect(result.status).not.toBe(0);
  expect(failures["large-files"].stderr).toContain("huge.bin");
  expect(failures["large-files"].stderr).not.toMatch(/big\.bin|lfs\.bin/);
  expect(failures["merge-conflicts"].stderr).toContain("conflict.ts:1");
  expect(failures["merge-conflicts"].stderr).toContain("conflict.ts:5");
  expect(failures["merge-conflicts"].stderr).not.toContain("notes.md");
  expect(failures["case-conflicts"].stderr).toContain("Docs, docs");
  expect(failures.symlinks.stderr).toContain("dangling");
  expect(failures.symlinks.stderr).not.toContain("link\n");
  expect(failures.shebangs.stderr).toContain("plain");
  expect(failures.shebangs.stderr).not.toContain("script");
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
  list("commitizen");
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
  list("gitleaks");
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
  list("permalinks");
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

it("leaves generated Go code alone and fails on gofumpt's file list", () => {
  list("gofumpt");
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
  list("clang-tidy");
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
  list("opa", "conftest");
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

it("checks the managed files of the manifest Nix's dev shell names", () => {
  const source = join(tools, "source");
  writeFileSync(source, "managed\n");
  const manifest = join(tools, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify([{ name: "managed.txt", mode: "copy", source }]),
  );
  list("files");
  // Outside the dev shell there is no manifest to check against.
  const outside = repo(["check"], { QUANTILE_FACTORY_FILES: "" });
  expect(outside.status).not.toBe(0);
  expect(outside.stderr).toContain("needs a managed-file manifest");
  const env = { QUANTILE_FACTORY_FILES: manifest };
  expect(repo(["files", "write"], env).status).toBe(0);
  expect(readFileSync(join(root, "sub/managed.txt"), "utf8")).toBe("managed\n");
  // `files write` runs at the shell hook's directory; check uses the root.
  rmSync(join(root, "sub/managed.txt"));
  const written = spawnSync(
    process.execPath,
    ["--import", tsx, bin, "files", "write", "--manifest", manifest],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, TSX_TSCONFIG_PATH: tsconfig },
    },
  );
  expect(written.status, written.stderr).toBe(0);
  execFileSync("git", ["add", "managed.txt"], { cwd: root });
  const clean = repo(["check"], env);
  expect(clean.status, clean.stderr).toBe(0);
  writeFileSync(join(root, "managed.txt"), "edited\n");
  const drift = repo(["check"], env);
  expect(drift.status).not.toBe(0);
  expect(drift.stderr).toContain("differ from fresh copies: managed.txt");
});

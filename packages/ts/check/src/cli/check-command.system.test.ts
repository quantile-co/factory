import { execFileSync } from "node:child_process";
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkCommand, type DomainChecks } from "./check-command.ts";

const home = process.cwd();
const path = process.env.PATH ?? "";
let root: string;
let tools: string;
let log: string;

// Each fake tool records its name and arguments and exits with FAIL_<TOOL>.
function fake(name: string): void {
  const file = join(tools, name);
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.REPO_LOG, JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]) + "\\n");
process.exit(Number(process.env["FAIL_" + ${JSON.stringify(name)}.replace(/-/g, "_").toUpperCase()] ?? 0));
`,
  );
  chmodSync(file, 0o755);
}

// A fake tool written in shell, for a test that needs its own behavior.
function script(name: string, body: string): void {
  writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(tools, name), 0o755);
}

function write(file: string, contents: string): void {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), contents);
}

// The repository's factory.json, listing the checks it runs.
function list(...checks: readonly string[]): void {
  write("factory.json", JSON.stringify({ check: checks }));
}

function git(...args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

interface Result {
  /** The exit code the factory command would end with. */
  readonly status: number;
  /** What the factory command would print as its error. */
  readonly stderr: string;
  readonly calls: readonly (readonly string[])[];
  readonly tools: readonly (string | undefined)[];
}

/** `factory check <args>` in the repository's `sub` directory. */
function check(
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
  domains: DomainChecks = {},
  toolPath = `${tools}:${path}`,
): Result {
  writeFileSync(log, "");
  vi.stubEnv("PATH", toolPath);
  vi.stubEnv("REPO_LOG", log);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  let status = 0;
  let stderr = "";
  try {
    checkCommand(domains)
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
      .parse(args, { from: "user" });
  } catch (error) {
    const code = (error as { exitCode?: unknown }).exitCode;
    status = typeof code === "number" && code !== 0 ? code : 1;
    stderr = error instanceof Error ? error.message : String(error);
  } finally {
    vi.unstubAllEnvs();
  }
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as string[]);
  return { status, stderr, calls, tools: calls.map(([tool]) => tool) };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-check-command-"));
  tools = join(root, ".tools");
  log = join(root, ".log");
  git("init", "-q");
  write(".gitignore", ".tools/\n.log\n");
  write("sub/.keep", "");
  mkdirSync(tools, { recursive: true });
  for (const tool of [
    "nixfmt",
    "shellcheck",
    "shfmt",
    "markdownlint-cli2",
    "yamllint",
    "taplo",
    "pnpm",
  ])
    fake(tool);
  process.chdir(join(root, "sub"));
});

afterEach(() => {
  process.chdir(home);
  rmSync(root, { recursive: true, force: true });
});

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
  const result = check([]);
  expect(result.status, result.stderr).toBe(0);
  // The catalog's order, not the list's.
  expect(result.tools).toEqual(["nixfmt", "shellcheck"]);
  expect(result.calls[0]).toEqual(["nixfmt", "--check", "default.nix"]);
  // Without .shellcheckrc, ShellCheck runs on its own defaults.
  expect(result.calls[1]?.slice(0, 2)).toEqual(["shellcheck", "--"]);
  expect(result.calls[1]?.slice(2).sort()).toEqual(["run.sh", "tool"]);
  write(".shellcheckrc", "");
  expect(check([]).calls[1]?.slice(0, 3)).toEqual([
    "shellcheck",
    "--rcfile",
    ".shellcheckrc",
  ]);
});

it("needs a factory.json whose check list names known checks", () => {
  write("default.nix", "{ }\n");
  const missing = check([]);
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
    const invalid = check([]);
    expect(invalid.status, config).not.toBe(0);
    expect(invalid.calls, config).toEqual([]);
  }
  write("factory.json", '{ "check": ["nixfmtt"] }');
  expect(check([]).stderr).toContain("unknown checks nixfmtt");
  // check-squared belongs to the same file.
  write(
    "factory.json",
    '{ "check": ["nixfmt"], "check-squared": { "protectedPaths": [] } }',
  );
  expect(check([]).tools).toEqual(["nixfmt"]);
});

it("stops at the first failing check with its exit code", () => {
  write("default.nix", "{ }\n");
  write("run.sh", "echo\n");
  list("nixfmt", "shellcheck");
  const result = check([], { FAIL_NIXFMT: "3" });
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
  const only = check(["--only", "markdown", "*.md", ":(exclude)AGENTS.md"]);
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
  const unknown = check(["--only", "nixfmtt"]);
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toContain("'nixfmtt' is invalid. expected one of");
  expect(unknown.calls).toEqual([]);
  // --only cannot run a check the repository has not chosen.
  const unlisted = check(["--only", "yamllint"]);
  expect(unlisted.status).not.toBe(0);
  expect(unlisted.stderr).toContain("yamllint is not listed in factory.json");
  const pathsWithoutCheck = check(["README.md"]);
  expect(pathsWithoutCheck.status).not.toBe(0);
  expect(pathsWithoutCheck.calls).toEqual([]);
});

it("names the check to remove when its tool is not installed", () => {
  write("a.yaml", "a: 1\n");
  list("yamllint");
  rmSync(join(tools, "yamllint"));
  // Only Git and the fake tools; the dev shell has a real yamllint.
  const gitPath = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  });
  const result = check([], {}, {}, `${tools}:${dirname(gitPath.trim())}`);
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
  write("tsconfig.build.json", "{ // comments allowed\n}\n");
  expect(check(["--only", "json"]).status).toBe(0);
  write("dup.json", '{ "a": 1, "b": { "c": 1, "c": 2 } }\n');
  write("bad.json", "{ a: 1 }\n");
  const result = check(["--only", "json"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('dup.json: duplicate key "c"');
  expect(result.stderr).toContain("bad.json:");
  expect(result.stderr).not.toContain("ok.json");
});

it("rejects large files, conflict markers, case conflicts, broken symlinks and executables without shebangs", () => {
  const names = [
    "large-files",
    "merge-conflicts",
    "case-conflicts",
    "symlinks",
    "shebangs",
  ] as const;
  list(...names);
  write("small.txt", "x\n");
  write("big.bin", "x".repeat(1200 * 1024));
  write("lfs.bin", "x".repeat(1300 * 1024));
  write(".gitattributes", "lfs.bin filter=lfs\n");
  write("notes.md", "a line\n======= \n");
  write("script", "#!/bin/sh\n");
  chmodSync(join(root, "script"), 0o755);
  symlinkSync("small.txt", join(root, "link"));
  git("add", ".");
  const clean = check([]);
  expect(clean.status, clean.stderr).toBe(0);
  write("huge.bin", "x".repeat(1200 * 1024 + 1));
  write("conflict.ts", "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> topic\n");
  write("Docs/a.md", "a\n");
  write("docs/b.md", "b\n");
  write("plain", "echo\n");
  chmodSync(join(root, "plain"), 0o755);
  symlinkSync("missing.txt", join(root, "dangling"));
  git("add", ".");
  const failed = (name: (typeof names)[number]): string => {
    const result = check(["--only", name]);
    expect(result.status, name).not.toBe(0);
    return result.stderr;
  };
  expect(failed("large-files")).toContain("huge.bin");
  expect(failed("large-files")).not.toMatch(/big\.bin|lfs\.bin/u);
  expect(failed("merge-conflicts")).toContain("conflict.ts:1");
  expect(failed("merge-conflicts")).toContain("conflict.ts:5");
  expect(failed("merge-conflicts")).not.toContain("notes.md");
  expect(failed("case-conflicts")).toContain("Docs, docs");
  expect(failed("symlinks")).toContain("dangling");
  expect(failed("symlinks")).not.toContain("link\n");
  expect(failed("shebangs")).toContain("plain");
  expect(failed("shebangs")).not.toContain("script");
});

it("rejects a snapshot file no test next to its folder names", () => {
  list("snapshots");
  write(
    "packages/ts/a/src/services/list.test.ts",
    'toMatchFileSnapshot("./__snapshots__/list.json")\n',
  );
  write("packages/ts/a/src/services/__snapshots__/list.json", "[]\n");
  write(
    "packages/py/a/tests/unit/test_list.py",
    'external_file("__snapshots__/list.txt")\n',
  );
  write("packages/py/a/tests/unit/__snapshots__/list.txt", "\n");
  const clean = check([]);
  expect(clean.status, clean.stderr).toBe(0);
  write("packages/ts/a/src/services/__snapshots__/left-behind.json", "[]\n");
  const failed = check([]);
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain(
    "packages/ts/a/src/services/__snapshots__/left-behind.json",
  );
  expect(failed.stderr).not.toContain("list.json");
  expect(failed.stderr).not.toContain("list.txt");
});

function commit(message: string): void {
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
}

it("checks only the commit messages a push would send", () => {
  list("commitizen");
  write(".cz.toml", "");
  commit("old: pushed already");
  const remote = join(root, ".tools", "remote.git");
  git("init", "-q", "--bare", remote);
  git("remote", "add", "origin", remote);
  git("push", "-q", "origin", "HEAD:refs/heads/main");
  fake("cz");
  commit("feat: first");
  commit("second");
  const result = check(["--only", "commitizen"]);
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
  git("add", "tracked.txt", ".gitignore");
  commit("chore: initial");
  // The fake lists the snapshot it scans, so the test can check its contents.
  script(
    "gitleaks",
    `printf '%s\\n' "$(printf '%s ' "gitleaks" "$@")" >> "$REPO_LOG.raw"
for last; do :; done
if [ "$1" = dir ]; then (cd "$last" && find . -type f -o -type l | sort) >> "$REPO_LOG.raw"; fi
printf '["gitleaks","%s"]\\n' "$1" >> "$REPO_LOG"`,
  );
  const result = check(["--only", "gitleaks"]);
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
  writeFileSync(join(root, ".git", "shallow"), git("rev-parse", "HEAD"));
  const shallow = check(["--only", "gitleaks"]);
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
  git("add", ".");
  expect(check(["--only", "permalinks"]).status).toBe(0);
  write("moving.md", `see https://${github}/tree/main/docs\n`);
  git("add", "moving.md");
  const result = check(["--only", "permalinks"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(`moving.md: ${github}/tree/main`);
  expect(result.stderr).not.toContain("upstream.yaml");
});

it("leaves generated Go code alone and fails on gofumpt's file list", () => {
  list("gofumpt");
  write("main.go", "package main\n");
  write("api.pb.go", "package main\n");
  script(
    "gofumpt",
    `printf '["gofumpt"%s]\\n' "$(for a; do printf ',"%s"' "$a"; done)" >> "$REPO_LOG"
echo "\${GOFUMPT_OUTPUT-}"`,
  );
  const clean = check(["--only", "gofumpt"]);
  expect(clean.status, clean.stderr).toBe(0);
  // Generated code is never reformatted.
  expect(clean.calls).toEqual([["gofumpt", "-extra", "-l", "--", "main.go"]]);
  const dirty = check(["--only", "gofumpt"], { GOFUMPT_OUTPUT: "main.go" });
  expect(dirty.status).not.toBe(0);
});

it("requires a compilation database entry for every C file clang-tidy checks", () => {
  list("clang-tidy");
  write(".clang-tidy", "");
  write("a.c", "int a;\n");
  write("b.c", "int b;\n");
  write("vendor/c.c", "int c;\n");
  git("add", "a.c", "b.c", "vendor/c.c");
  fake("clang-tidy");
  const missing = check(["--only", "clang-tidy"]);
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("compile_commands.json");
  write(
    "compile_commands.json",
    JSON.stringify([{ directory: root, file: "a.c", command: "cc a.c" }]),
  );
  const partial = check(["--only", "clang-tidy"]);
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
  const complete = check(["--only", "clang-tidy"]);
  expect(complete.status, complete.stderr).toBe(0);
  expect(complete.calls).toEqual([["clang-tidy", "-p", ".", "a.c", "b.c"]]);
});

it("runs OPA tests only when a policy has tests, and fails Conftest that evaluates nothing", () => {
  list("opa", "conftest");
  write("policy/deny.rego", "package main\n");
  write("data.json", "{}\n");
  fake("opa");
  expect(check(["--only", "opa"]).calls).toEqual([]);
  write("policy/deny_test.rego", "package main\n");
  // Only Rego files, so OPA never loads data.json as policy data.
  expect(check(["--only", "opa"]).calls).toEqual([
    [
      "opa",
      "test",
      "--fail-on-empty",
      "policy/deny.rego",
      "policy/deny_test.rego",
    ],
  ]);
  write("conftest.toml", 'policy = "policy"\n');
  script(
    "conftest",
    `printf '["conftest"]\\n' >> "$REPO_LOG"
echo "$CONFTEST_RESULTS"`,
  );
  const none = check(["--only", "conftest", "data.json"], {
    CONFTEST_RESULTS: '[{"filename":"data.json","successes":0}]',
  });
  expect(none.status).not.toBe(0);
  expect(none.stderr).toContain("evaluated no policy rule");
  const evaluated = check(["--only", "conftest", "data.json"], {
    CONFTEST_RESULTS: '[{"filename":"data.json","successes":2}]',
  });
  expect(evaluated.status, evaluated.stderr).toBe(0);
});

it("audits workflow, action and Dependabot files offline and pedantically, with the repository's zizmor config when it has one", () => {
  list("zizmor");
  fake("zizmor");
  // No workflow or action file: zizmor would fail on an empty selection.
  write(".github/renovate.json", "{}\n");
  expect(check([]).calls).toEqual([]);
  write(".github/workflows/check.yaml", "name: Check\n");
  write(".github/actions/setup/action.yml", "name: Setup\n");
  write(".github/dependabot.yml", "version: 2\n");
  const flags = ["--offline", "--no-progress", "--quiet", "--pedantic"];
  const files = [
    ".github/actions/setup/action.yml",
    ".github/dependabot.yml",
    ".github/workflows/check.yaml",
  ];
  expect(check([]).calls).toEqual([["zizmor", ...flags, "--", ...files]]);
  write(".github/zizmor.yaml", "rules: {}\n");
  const configured = check([], { FAIL_ZIZMOR: "14" });
  // zizmor's exit code for a high finding.
  expect(configured.status).toBe(14);
  expect(configured.calls).toEqual([
    ["zizmor", ...flags, "--config", ".github/zizmor.yaml", "--", ...files],
  ]);
});

it("fails on each smell in Qlty's report, since Qlty exits 0 with smells", () => {
  list("qlty-smells");
  script(
    "qlty",
    `printf '%s\\n' "$(printf '["qlty","%s"]' "$*")" >> "$REPO_LOG"
echo "$QLTY_TELEMETRY" >> "$REPO_LOG.telemetry"
echo "$QLTY_REPORT"`,
  );
  const smell = (file: string, text: string): unknown => ({
    ruleId: "qlty:function-complexity",
    message: { text },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: file },
          region: { startLine: 7 },
        },
      },
    ],
  });
  const printed = vi.spyOn(console, "log").mockImplementation(() => {});
  const found = check([], {
    QLTY_REPORT: JSON.stringify({
      runs: [{ results: [smell("a.ts", "complex"), smell("b.py", "nested")] }],
    }),
  });
  expect(found.status).toBe(1);
  expect(found.stderr).toBe("Qlty found 2 smells");
  expect(printed.mock.calls).toEqual([["a.ts:7: complex"], ["b.py:7: nested"]]);
  printed.mockRestore();
  expect(found.calls).toEqual([
    [
      "qlty",
      "smells --all --sarif --quiet --no-upgrade-check --no-cloud-config",
    ],
  ]);
  expect(readFileSync(`${log}.telemetry`, "utf8")).toBe("off\n");
  const clean = check([], { QLTY_REPORT: '{"runs":[{"results":[]}]}' });
  expect(clean.status, clean.stderr).toBe(0);
  // A report without a result list is not a clean one.
  const empty = check([], { QLTY_REPORT: "{}" });
  expect(empty.status).toBe(1);
  expect(empty.stderr).toBe("Qlty's report lists no results");
});

it("runs the files and build-config checks with the functions the factory command passes it", () => {
  list("files", "build-config");
  // Without them, as outside the dev shell, the listed check fails.
  const outside = check([]);
  expect(outside.status).not.toBe(0);
  expect(outside.stderr).toContain("needs a managed-file manifest");
  const lists = check(["--only", "build-config"]);
  expect(lists.status).not.toBe(0);
  expect(lists.stderr).toContain("needs the factory command's build config");
  const roots: string[] = [];
  const passed = check(
    [],
    {},
    {
      files: (repository) => roots.push(`files ${repository}`),
      buildConfig: (repository) => roots.push(`build-config ${repository}`),
    },
  );
  expect(passed.status, passed.stderr).toBe(0);
  // Each gets the repository's root, not the directory the command ran in.
  const top = git("rev-parse", "--show-toplevel").trim();
  expect(roots).toEqual([`files ${top}`, `build-config ${top}`]);
});

it("runs the Python tools from the uv workspace's environment, never from PATH", () => {
  list("mypy", "pylint", "import-linter", "vulture", "deptry", "python-tests");
  // A repository without Python runs none of them, with no uv at all.
  const typescriptOnly = check([]);
  expect(typescriptOnly.status, typescriptOnly.stderr).toBe(0);
  expect(typescriptOnly.calls).toEqual([]);
  write("pyproject.toml", "");
  write("packages/py/one/pyproject.toml", "");
  write("packages/py/one/src/one/main.py", "");
  // The fake uv runs the launcher the way Python would: it finds the tool
  // only in UV_TOOLS, the environment's own programs.
  script(
    "uv",
    `[ "$4" = -c ] && shift 5 || shift 7
case " $UV_TOOLS " in *" $1 "*) ;; *) exit 127 ;; esac
[ "$1" = "$UV_FAILS" ] && exit 3
printf '["%s"]\\n' "\${MYPYPATH:+MYPYPATH=$MYPYPATH }$*" >> "$REPO_LOG"`,
  );
  write("packages/py/one/tests/conftest.py", "");
  write("packages/py/two/pyproject.toml", "");
  write("packages/py/two/src/two/main.py", "");
  write("packages/py/two/tests/conftest.py", "");
  write("conftest.py", "");
  const passed = check([], {
    UV_TOOLS:
      "mypy pylint lint-imports vulture deptry factory_check.cli.check_tests",
  });
  expect(passed.status, passed.stderr).toBe(0);
  expect(passed.tools).toEqual([
    // Each package's own code is found by the name it is imported by, and
    // every other file by its path, so two packages may each have a
    // tests/conftest.py.
    "MYPYPATH=packages/py/one/src:packages/py/two/src mypy --cache-dir /dev/null --namespace-packages --explicit-package-bases -- packages/py/one/src/one/main.py packages/py/one/tests/conftest.py packages/py/two/src/two/main.py packages/py/two/tests/conftest.py",
    // A file outside the packages is checked on its own, with the same mypy.
    "mypy --cache-dir /dev/null --namespace-packages --explicit-package-bases -- conftest.py",
    "pylint --recursive=y -- packages/py",
    "lint-imports",
    "vulture packages/py",
    "deptry src",
    "deptry src",
    "factory_check.cli.check_tests",
  ]);
  // mypy on PATH does not count: the project's environment lacks it.
  fake("mypy");
  const missing = check([], { UV_TOOLS: "pylint" });
  expect(missing.status).toBe(1);
  expect(missing.stderr).toBe(
    "mypy is not installed; install it or remove mypy from factory.json",
  );
  expect(missing.calls).toEqual([]);
  // Factory's own Python comes with the one dev dependency.
  const bare = check(["--only", "python-tests"], { UV_TOOLS: "pylint" });
  expect(bare.status).toBe(1);
  expect(bare.stderr).toBe(
    "factory-python is not installed; install it or remove python-tests from factory.json",
  );
  // A tool that fails is named, not uv.
  const failed = check(["--only", "pylint"], {
    UV_TOOLS: "pylint",
    UV_FAILS: "pylint",
  });
  expect(failed.status).toBe(3);
  expect(failed.stderr).toBe("pylint failed");
});

it("runs the structure and packaging checks through pnpm", () => {
  list("dependency-cruiser", "knip", "publint", "attw");
  write(".dependency-cruiser.ts", "export default {};\n");
  write(
    "packages/ts/one/package.json",
    JSON.stringify({ name: "one", version: "1.0.0", exports: { ".": "./a" } }),
  );
  write(
    "packages/ts/two/package.json",
    JSON.stringify({ name: "two", version: "1.0.0", bin: "./two" }),
  );
  write(
    "packages/ts/hidden/package.json",
    JSON.stringify({ name: "hidden", version: "1.0.0", private: true }),
  );
  git("add", ".");
  // A dev dependency the repository has not installed is not installed,
  // though pnpm itself is there.
  const bare = check([]);
  expect(bare.status).toBe(1);
  expect(bare.stderr).toBe(
    "depcruise is not installed; install it or remove dependency-cruiser from factory.json",
  );
  expect(bare.calls).toEqual([]);
  for (const tool of ["depcruise", "knip", "publint", "attw"])
    write(`node_modules/.bin/${tool}`, "");
  // Like pnpm, the fake writes a tarball where `pack` is told to.
  writeFileSync(
    join(tools, "pnpm"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.REPO_LOG, JSON.stringify(["pnpm", path.basename(process.cwd()), ...args]) + "\\n");
if (args[0] === "pack") fs.writeFileSync(path.join(args[2], path.basename(process.cwd()) + ".tgz"), "");
`,
  );
  const result = check([]);
  expect(result.status, result.stderr).toBe(0);
  const top = git("rev-parse", "--show-toplevel").trim();
  const pnpm = result.calls.map(([, directory = "", ...args]) =>
    [directory.replace(top.split("/").at(-1) ?? "", "."), ...args]
      .join(" ")
      .replace(/ \S+\/factory-pack-\S+\//u, " <packed>/")
      .replace(/ \S+\/factory-pack-\S+/u, " <packed>"),
  );
  expect(pnpm).toEqual([
    ". exec depcruise --config .dependency-cruiser.ts -- packages/ts",
    ". exec knip",
    // Every published package is packed and linted, never the private one.
    "one pack --pack-destination <packed>",
    ". exec publint run --strict <packed>/one.tgz",
    "two pack --pack-destination <packed>",
    ". exec publint run --strict <packed>/two.tgz",
    // A package without exports has no types to resolve.
    "one pack --pack-destination <packed>",
    ". exec attw --profile esm-only <packed>/one.tgz",
    "two pack --pack-destination <packed>",
  ]);
});

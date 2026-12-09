#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
const { SONAR_HOST_URL, SONAR_TOKEN, ...repoEnv } = process.env;

function run(
  command: string,
  args: readonly string[] = [],
  extra: NodeJS.ProcessEnv = {},
) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...repoEnv, ...extra },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.signal) {
    process.kill(process.pid, result.signal);
    throw new Error("Interrupted");
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// Oxlint lints the scripts and Oxfmt formats them and the JSON manifests.
const javascript = [
  "nix",
  "apps",
  "packages",
  "package.json",
  "tsconfig.json",
  "turbo.json",
  "etc/oxfmt",
  "etc/oxlint",
  "etc/pnpm",
  "etc/turbo",
];
const [action, ...args] = process.argv.slice(2);
if (args.length) throw new Error("Unexpected repository task arguments");
switch (action) {
  case "check":
    run("factory-files", ["check"]);
    run("nix", ["flake", "check", "."]);
    for (const check of [
      "check-git-hooks",
      "check-nixfmt",
      "check-deadnix",
      "check-statix",
      "check-editorconfig",
      "check-shellcheck",
      "check-shfmt",
      "check-markdown",
      "check-actionlint",
      "check-semgrep",
      "check-trivy",
      "check-typos",
      "check-vale",
      "check-yamllint",
      "check-taplo",
      "check-taplo-format",
    ]) {
      if (check === "check-semgrep")
        run("test-semgrep", [], { SEMGREP_TESTS_DIR: ".semgrep/tests" });
      run(check);
    }
    run("pnpm", ["exec", "tsc", "--noEmit"]);
    run("pnpm", ["exec", "oxlint", ...javascript]);
    run("pnpm", ["exec", "oxfmt", "--check", ...javascript]);
    run("check-sonarqube", [], { SONAR_HOST_URL, SONAR_TOKEN });
    break;
  case "test":
    run("pnpm", [
      "exec",
      "vitest",
      "run",
      "nix",
      "--exclude",
      "packages/**",
      "--maxWorkers=4",
    ]);
    break;
  case "fix":
    run("factory-files", ["write"]);
    for (const fix of [
      "fix-nixfmt",
      "fix-shfmt",
      "fix-taplo",
      "fix-editorconfig-eof",
    ])
      run(fix);
    run("pnpm", ["exec", "oxlint", "--fix", ...javascript]);
    run("pnpm", ["exec", "oxfmt", "--write", ...javascript]);
    break;
  default:
    throw new Error("Expected check, fix or test");
}

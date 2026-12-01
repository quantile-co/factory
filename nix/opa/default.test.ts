import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("runs selected Rego unit tests and rejects missing or failing tests without editing policies", () => {
  const root = new URL("../../", import.meta.url);
  const work = mkdtempSync(join(tmpdir(), "factory-opa-"));
  const repo = join(work, "consumer");
  try {
    mkdirSync(join(repo, "policy"), { recursive: true });
    const files = {
      "policy/main.rego": `package main
import rego.v1
deny contains "version too low" if { input.version < data.settings.minimum_version }
`,
      "policy/main_test.rego": `package main
import rego.v1
test_accept if { count(deny) == 0 with input as {"version": 2} }
test_reject if { "version too low" in deny with input as {"version": 1} }
test_yaml_not_implicit_data if { not data.incidental_workflow }
`,
      "policy/unselected.rego": `package main
import rego.v1
deny contains "unselected policy loaded"
`,
      "policy/workflow.yaml": "incidental_workflow: true\n",
      "minimum.json": '{"settings":{"minimum_version":2}}\n',
    };
    for (const [file, source] of Object.entries(files)) {
      writeFileSync(join(repo, file), source);
    }
    const run = (command: string, args: string[], cwd = repo) => {
      const result = spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        timeout: 120_000,
      });
      if (result.error) throw result.error;
      return {
        status: result.status,
        stdout: result.stdout,
        output: result.stdout + result.stderr,
      };
    };
    expect(run("git", ["init", "--quiet"]).status).toBe(0);
    const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
        pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      in (pkgs.lib.evalModules {
        modules = [ f.nixModules.opa ]; specialArgs = { inherit pkgs; };
      }).config.quantile-co.factory.opa.test.package`;
    const built = run(
      "nix",
      ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
      work,
    );
    expect(built.status, built.output).toBe(0);
    const test = join(built.stdout.trim(), "bin/test-opa");
    writeFileSync(join(work, "outside.rego"), files["policy/main.rego"]);
    symlinkSync(join(work, "outside.rego"), join(repo, "policy/linked.rego"));
    const traversal = run(test, [
      "--policy",
      "policy",
      "--namespace",
      "main",
      "--policy-file",
      "../../outside.rego",
    ]);
    expect(traversal.status).not.toBe(0);
    expect(traversal.output).toContain("Rego policy escapes --policy");
    const linked = run(test, [
      "--policy",
      "policy",
      "--namespace",
      "main",
      "--policy-file",
      "linked.rego",
    ]);
    expect(linked.status).not.toBe(0);
    expect(linked.output).toContain("Missing or invalid Rego policy");
    const args = [
      "--policy",
      "policy",
      "--namespace",
      "main",
      "--policy-file",
      "main.rego",
      "--policy-file",
      "main_test.rego",
      "--data",
      "minimum.json",
    ];
    const tests = run(test, args);
    expect(tests.status, tests.output).toBe(0);
    expect(tests.output).toContain("PASS: 3/3");
    const unit = join(repo, "policy/main_test.rego");
    writeFileSync(
      unit,
      `${files["policy/main_test.rego"]}test_expected_failure if false\n`,
    );
    const failingUnit = run(test, args);
    expect(failingUnit.status).not.toBe(0);
    expect(failingUnit.output).toContain("test_expected_failure: FAIL");
    writeFileSync(unit, files["policy/main_test.rego"]);

    const wrongTests = run(test, [
      ...args.slice(0, 3),
      "absent",
      ...args.slice(4),
    ]);
    expect(wrongTests.status).not.toBe(0);
    expect(wrongTests.output).toContain("no tests were run");
    const noUnitTests = run(test, [
      "--policy",
      "policy",
      "--namespace",
      "main",
      "--policy-file",
      "main.rego",
      "--data",
      "minimum.json",
    ]);
    expect(noUnitTests.status).not.toBe(0);
    expect(noUnitTests.output).toContain("no tests were run");

    for (const [file, source] of Object.entries(files)) {
      expect(readFileSync(join(repo, file), "utf8")).toBe(source);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 180_000);

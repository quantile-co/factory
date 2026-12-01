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

it("checks selected workloads against explicit policies and data without rewriting inputs", () => {
  const root = new URL("../../", import.meta.url);
  const work = mkdtempSync(join(tmpdir(), "factory-conftest-"));
  const repo = join(work, "consumer");
  try {
    mkdirSync(join(repo, "policy"), { recursive: true });
    mkdirSync(join(repo, "workload"));
    const files = {
      "policy/main.rego": `package main
import rego.v1
deny contains "version too low" if { below_minimum }
`,
      "policy/version.rego": `package main
import rego.v1
below_minimum if { input.version < data.settings.minimum_version }
`,
      "policy/unselected.rego": `package main
import rego.v1
deny contains "unselected policy loaded"
`,
      "minimum.json": '{"settings":{"minimum_version":2}}\n',
      "workload/config with spaces.json": '{"version":2}\n',
    };
    for (const [file, source] of Object.entries(files)) {
      writeFileSync(join(repo, file), source);
    }
    const external = join(work, "external.json");
    writeFileSync(external, '{"version":0}\n');
    symlinkSync(external, join(repo, "workload/linked.json"));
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
    expect(
      run("git", ["init", "--quiet", "--initial-branch=main"]).status,
    ).toBe(0);
    expect(run("git", ["add", "."]).status).toBe(0);
    const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
        pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      in (pkgs.lib.evalModules {
        modules = [ f.nixModules.conftest ]; specialArgs = { inherit pkgs; };
      }).config.quantile-co.factory.conftest.check.package`;
    const built = run(
      "nix",
      ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
      work,
    );
    expect(built.status, built.output).toBe(0);
    const check = join(built.stdout.trim(), "bin/check-opa");
    writeFileSync(join(work, "outside.rego"), files["policy/main.rego"]);
    symlinkSync(join(work, "outside.rego"), join(repo, "policy/linked.rego"));
    const traversal = run(check, [
      "--policy",
      "policy",
      "--namespace",
      "main",
      "--policy-file",
      "../../outside.rego",
    ]);
    expect(traversal.status).not.toBe(0);
    expect(traversal.output).toContain("Rego policy escapes --policy");
    const linked = run(check, [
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
      "version.rego",
      "--data",
      "minimum.json",
    ];
    const good = run(check, [...args, "--", "workload/*.json"]);
    expect(good.status, good.output).toBe(0);
    expect(good.output).toContain('"successes": 1');
    const wrongNamespace = run(check, [
      ...args.slice(0, 3),
      "absent",
      ...args.slice(4),
      "--",
      "workload/*.json",
    ]);
    expect(wrongNamespace.status).not.toBe(0);
    expect(wrongNamespace.output).toContain("No Conftest checks executed");
    const missing = run(check, [...args, "--", "missing/*.json"]);
    expect(missing.status).not.toBe(0);
    expect(missing.output).toContain("No workload inputs selected");
    const bad = join(repo, "workload/bad with spaces.json");
    writeFileSync(bad, '{"version":1}\n');
    const rejected = run(check, [...args, "--", "workload/*.json"]);
    expect(rejected.status).not.toBe(0);
    expect(rejected.output).toContain("version too low");
    expect(readFileSync(bad, "utf8")).toBe('{"version":1}\n');
    rmSync(bad);
    // With no extra data or explicit policy files, the directory policy still applies.
    const unselected = run(check, [
      "--policy",
      "policy",
      "--namespace",
      "main",
      "--",
      "workload/*.json",
    ]);
    expect(unselected.status).not.toBe(0);
    expect(unselected.output).toContain("unselected policy loaded");
    for (const [file, source] of Object.entries(files)) {
      expect(readFileSync(join(repo, file), "utf8")).toBe(source);
    }
    expect(readFileSync(external, "utf8")).toBe('{"version":0}\n');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 180_000);

import { spawnSync } from "node:child_process";
import {
  existsSync,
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

function exerciseFormatter(
  tool: "gofumpt" | "goimports",
  bad: string,
  expected: string,
) {
  const root = new URL("../", import.meta.url);
  const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    cfg = (pkgs.lib.evalModules {
      modules = [ f.nixModules.${tool} ]; specialArgs = { inherit pkgs; };
    }).config.quantile-co.factory.${tool};
  in [ cfg.package.out cfg.check.package.out cfg.fix.package.out ]`;
  const built = spawnSync(
    "nix",
    ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
    {
      encoding: "utf8",
      timeout: 150_000,
    },
  );
  if (built.error) throw built.error;
  expect(built.status, built.stderr).toBe(0);
  const outputs = built.stdout.trim().split("\n");
  const binary = (name: string) => {
    const path = outputs
      .map((output) => join(output, "bin", name))
      .find((path) => existsSync(path));
    if (!path) throw new Error(`Missing ${name} in ${built.stdout}`);
    return path;
  };
  const check = binary(`check-${tool}`);
  const fix = binary(`fix-${tool}`);
  const formatter = binary(tool);
  const temp = mkdtempSync(join(tmpdir(), `factory-${tool}-`));
  const work = join(temp, "repo");
  try {
    mkdirSync(work);
    const run = (command: string, args: string[] = [], env = {}) => {
      const result = spawnSync(command, args, {
        cwd: work,
        env: { ...process.env, ...env },
        encoding: "utf8",
        timeout: 30_000,
      });
      if (result.error) throw result.error;
      return { status: result.status, output: result.stdout + result.stderr };
    };
    expect(
      run("git", ["init", "--quiet", "--initial-branch=main"]).status,
    ).toBe(0);
    const tracked = join(work, "tracked.go");
    const untracked = join(work, "untracked.go");
    const generated = join(work, "code.gen.go");
    const external = join(temp, "outside.go");
    writeFileSync(tracked, bad);
    writeFileSync(generated, bad);
    writeFileSync(external, bad);
    symlinkSync(external, join(work, "linked.go"));
    expect(
      run("git", ["add", "tracked.go", "code.gen.go", "linked.go"]).status,
    ).toBe(0);
    writeFileSync(untracked, bad);
    const dirty = run(check, ["tracked.go"]);
    expect(dirty.status).not.toBe(0);
    expect(dirty.output).toContain("tracked.go");
    expect(readFileSync(tracked, "utf8")).toBe(bad);
    expect(run(fix).status).toBe(0);
    expect(readFileSync(tracked, "utf8")).toBe(expected);
    expect(readFileSync(untracked, "utf8")).toBe(bad);
    expect(readFileSync(generated, "utf8")).toBe(bad);
    expect(readFileSync(external, "utf8")).toBe(bad);
    const remaining = run(check);
    expect(remaining.status).not.toBe(0);
    expect(remaining.output).toContain("untracked.go");
    expect(run(check, ["tracked.go"]).status).toBe(0);
    if (tool === "gofumpt")
      expect(run(check, [], { GOFUMPT_EXTRA: "invalid" }).status).toBe(2);
    expect(run(check, ["missing/**/*.go"]).status).not.toBe(0);
    const direct = run(formatter, ["-l", tracked]);
    expect(direct.status).toBe(0);
    expect(direct.output).toBe("");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

it("gofumpt simplifies grouped declarations only in selected tracked files", () => {
  exerciseFormatter(
    "gofumpt",
    "package fixture\n\nvar (\n\tanswer = 42\n)\n",
    "package fixture\n\nvar answer = 42\n",
  );
}, 180_000);

it("goimports removes unused imports only in selected tracked files", () => {
  exerciseFormatter(
    "goimports",
    'package fixture\n\nimport "fmt"\n\nvar answer = 42\n',
    "package fixture\n\nvar answer = 42\n",
  );
}, 180_000);

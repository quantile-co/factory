import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("runs strict JSON checks from one consumer-owned Prek config without installing hooks", () => {
  const root = new URL("../../", import.meta.url);
  const repo = mkdtempSync(join(tmpdir(), "factory-json-"));
  try {
    const build = () => {
      const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
        pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      in (pkgs.lib.evalModules {
        modules = [ f.nixModules.prek ];
        specialArgs = { inherit pkgs; };
      }).config.quantile-co.factory.prek.checkJson.package`;
      const result = spawnSync(
        "nix",
        [
          "--extra-experimental-features",
          "nix-command flakes",
          "build",
          "--no-link",
          "--print-out-paths",
          "--impure",
          "--expr",
          expr,
        ],
        { encoding: "utf8", timeout: 120_000 },
      );
      if (result.error) throw result.error;
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim().split("\n")[0];
    };
    const run = (command: string, args: string[] = [], input?: string) => {
      const result = spawnSync(command, args, {
        cwd: repo,
        env: { ...process.env, PREK_CONFIG_FILE: "hooks config.yaml" },
        input,
        encoding: "utf8",
        timeout: 60_000,
      });
      if (result.error) throw result.error;
      return {
        status: result.status,
        output: result.stdout + result.stderr,
        stdout: result.stdout,
      };
    };
    const source = join(repo, "source with spaces/settings.json");
    const config = join(repo, "hooks config.yaml");
    mkdirSync(join(repo, "source with spaces"));
    copyFileSync(
      new URL("../../etc/prek/.pre-commit-config.yaml", import.meta.url),
      config,
    );
    writeFileSync(source, '{"enabled": true}\n');
    writeFileSync(
      join(repo, "tsconfig.json"),
      '{\n  // JSONC, deliberately excluded\n  "compilerOptions": {}\n}\n',
    );
    expect(
      run("git", ["init", "--quiet", "--initial-branch=main"]).status,
    ).toBe(0);
    expect(run("git", ["add", "."]).status).toBe(0);
    const check = join(build(), "bin/check-json");
    expect(run(check).status).toBe(0);
    expect(existsSync(join(repo, ".git/hooks/pre-push"))).toBe(false);

    for (const [text, diagnostic] of [
      ['{"enabled": true,}\n', "Failed to json decode"],
      ['{"enabled": true, "enabled": false}\n', "Duplicate key"],
      ["{}\n{}\n", "Extra data"],
    ]) {
      writeFileSync(source, text);
      const rejected = run(check);
      expect(rejected.status).not.toBe(0);
      expect(rejected.output).toContain(diagnostic);
      expect(readFileSync(source, "utf8")).toBe(text);
    }
    writeFileSync(source, '{"enabled": true}\n');
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace("tsconfig\\.json$", "^$"),
    );
    const strict = run(check);
    expect(strict.status).not.toBe(0);
    expect(strict.output).toContain("tsconfig.json: Failed to json decode");
    expect(existsSync(join(repo, ".git/hooks/pre-push"))).toBe(false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 150_000);

it("generates an opt-in pre-push config without enabling fixes or changing other hooks", () => {
  const source = new URL("../../", import.meta.url);
  const template = readFileSync(
    new URL("../../etc/prek/.pre-commit-config.yaml", import.meta.url),
    "utf8",
  );
  const buildConfig = (ids: string[]) => {
    const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${source.href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    in (pkgs.lib.evalModules {
      modules = [ f.nixModules.prek ]; specialArgs = { inherit pkgs; };
    }).config.quantile-co.factory.prek.withPrePush [ ${ids.map((id) => JSON.stringify(id)).join(" ")} ]`;
    const result = spawnSync(
      "nix",
      [
        "--extra-experimental-features",
        "nix-command flakes",
        "build",
        "--no-link",
        "--print-out-paths",
        "--impure",
        "--expr",
        expr,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (result.error) throw result.error;
    return result;
  };
  interface Hook {
    id: string;
    entry: string;
    stages?: string[];
  }
  const hooks = (input: string) => {
    const config = parse(input) as {
      default_stages: string[];
      repos: { hooks: Hook[] }[];
    };
    return (id: string) =>
      config.repos
        .flatMap((repo) => repo.hooks)
        .filter((hook) => hook.id === id)
        .map((hook) => ({
          entry: hook.entry,
          stages: hook.stages ?? config.default_stages,
        }));
  };
  const manualChecks = {
    "keep-sorted": "keep-sorted --mode lint",
    markdown: "factory-repo check --only markdown",
    "clang-format": "check-clang-format",
    "clang-tidy": "check-clang-tidy",
  };
  const enabled = buildConfig([...Object.keys(manualChecks), "check-json"]);
  expect(enabled.status, enabled.stderr).toBe(0);
  const before = hooks(template);
  const after = hooks(readFileSync(enabled.stdout.trim(), "utf8"));
  for (const [id, entry] of Object.entries(manualChecks)) {
    expect(before(id)).toEqual([{ entry, stages: ["manual"] }]);
    expect(after(id)).toEqual([{ entry, stages: ["pre-push"] }]);
  }
  expect(after("check-json")).toEqual([
    { entry: "check-json", stages: ["pre-push"] },
  ]);
  expect(after("shellcheck")).toEqual([
    { entry: "factory-repo check --only shellcheck", stages: ["manual"] },
  ]);
  expect(after("keep-sorted-fix")).toEqual([
    { entry: "keep-sorted --mode fix", stages: ["manual"] },
  ]);
  for (const [id, reason] of [
    ["keep-sorted-fix", "Fix hooks must stay manual"],
    ["does-not-exist", "Expected one native Prek hook"],
  ]) {
    const rejected = buildConfig([id]);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain(reason);
  }
}, 180_000);

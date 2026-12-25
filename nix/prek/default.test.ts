import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("generates an opt-in pre-push config without changing other hooks", () => {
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
    markdown: "factory check --only markdown",
    "clang-tidy": "factory check --only clang-tidy",
  };
  const enabled = buildConfig([
    ...Object.keys(manualChecks),
    "check-added-large-files",
  ]);
  expect(enabled.status, enabled.stderr).toBe(0);
  const before = hooks(template);
  const after = hooks(readFileSync(enabled.stdout.trim(), "utf8"));
  for (const [id, entry] of Object.entries(manualChecks)) {
    expect(before(id)).toEqual([{ entry, stages: ["manual"] }]);
    expect(after(id)).toEqual([{ entry, stages: ["pre-push"] }]);
  }
  // A hook already at pre-push through default_stages stays there.
  expect(after("check-added-large-files")).toEqual([
    { entry: "check-added-large-files", stages: ["pre-push"] },
  ]);
  expect(after("shellcheck")).toEqual([
    { entry: "factory check --only shellcheck", stages: ["manual"] },
  ]);
  const rejected = buildConfig(["does-not-exist"]);
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toContain("Expected one native Prek hook");
}, 180_000);

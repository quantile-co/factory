import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseProtectedPaths } from "../../../packages/shared/src/features/check/squared.ts";

it("generates a config Check squared accepts, with only the repository's additions", () => {
  const generate = (protectedPaths: string) => {
    const expression = `let
      f = builtins.getFlake ${JSON.stringify(`git+${new URL("../../../", import.meta.url).href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    in (pkgs.lib.evalModules {
      specialArgs = { inherit pkgs; };
      modules = [ f.nixModules.github f.nixModules.oxfmt
        ${protectedPaths === "" ? "" : `{ quantile-co.factory.github.checkSquared.protectedPaths = ${protectedPaths}; }`} ];
    }).config.quantile-co.factory.github.checkSquared.configFile`;
    const path = execFileSync(
      "nix",
      [
        "build",
        "--no-link",
        "--print-out-paths",
        "--impure",
        "--expr",
        expression,
      ],
      { encoding: "utf8", timeout: 120_000 },
    ).trim();
    return parseProtectedPaths(readFileSync(path, "utf8"));
  };
  expect(generate("")).toEqual([]);
  expect(generate(`[ "apps/web/docusaurus.config.ts" "etc/**" ]`)).toEqual([
    "apps/web/docusaurus.config.ts",
    "etc/**",
  ]);
}, 150_000);

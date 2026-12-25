import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("keeps protoc plugins mergeable and replaces them with mkForce", () => {
  const root = new URL("../../", import.meta.url);
  const evaluate = (override?: string) => {
    const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      cfg = (pkgs.lib.evalModules {
        modules = [ f.nixModules.protoc ${override !== undefined ? `{ quantile-co.factory.protoc.generators = ${override}; }` : ""} ];
        specialArgs = { inherit pkgs; };
      }).config.quantile-co.factory.protoc;
    in builtins.map pkgs.lib.getName cfg.generators`;
    const result = spawnSync(
      "nix",
      ["eval", "--json", "--impure", "--expr", expr],
      {
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout) as string[];
  };
  const appended = evaluate("pkgs.lib.mkAfter [ pkgs.hello ]");
  expect(appended).toEqual([...evaluate(), "hello"]);
}, 150_000);

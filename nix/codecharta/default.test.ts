import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("provides a ccsh that maps a folder and merges a table of numbers, with no host tools", () => {
  const root = new URL("../../", import.meta.url);
  const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = import f.inputs.nixpkgs { system = builtins.currentSystem; };
    cfg = (pkgs.lib.evalModules {
      modules = [ f.nixModules.codecharta ];
      specialArgs = { inherit pkgs; };
    }).config.quantile-co.factory.codecharta;
    in cfg.package`;
  const built = spawnSync(
    "nix",
    ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
    { encoding: "utf8", timeout: 300_000 },
  );
  expect(built.status, built.stderr).toBe(0);
  const ccsh = join(built.stdout.trim(), "bin/ccsh");
  const work = mkdtempSync(join(tmpdir(), "factory-codecharta-"));
  const run = (args: readonly string[]) =>
    spawnSync(ccsh, args, {
      cwd: work,
      // Not even a Java: the package brings its own.
      env: { HOME: work, PATH: "" },
      encoding: "utf8",
      timeout: 120_000,
    });
  try {
    writeFileSync(
      join(work, "sum.ts"),
      "export const sum = (a: number, b: number): number => (a > b ? a + b : b);\n",
    );
    writeFileSync(join(work, "numbers.csv"), "path,imported_by\nsum.ts,7\n");
    const analysed = run([
      "analyse",
      ".",
      "-q",
      "--without=domainlanguageparser",
      "-e",
      "numbers\\.csv",
      "-o",
      "code.cc.json.gz",
    ]);
    expect(analysed.status, analysed.stderr).toBe(0);
    const imported = run([
      "csvimport",
      "numbers.csv",
      "--path-column-name=path",
      "-d",
      ",",
      "-o",
      "numbers.cc.json.gz",
    ]);
    expect(imported.status, imported.stderr).toBe(0);
    const merged = run([
      "merge",
      "code.cc.json.gz",
      "numbers.cc.json.gz",
      "-o",
      "map.cc.json.gz",
    ]);
    expect(merged.status, merged.stderr).toBe(0);
    const map = gunzipSync(readFileSync(join(work, "map.cc.json.gz"))).toString(
      "utf8",
    );
    // CodeCharta's own count and ours, on the same file.
    expect(map).toContain('"sum.ts"');
    expect(map).toMatch(/"imported_by":7/u);
    expect(map).toMatch(/"complexity":\d/u);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 450_000);

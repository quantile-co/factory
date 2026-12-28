import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("provides a Qlty that reports smells with the generated config and no host tools", () => {
  const root = new URL("../../", import.meta.url);
  const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = import f.inputs.nixpkgs { system = builtins.currentSystem; config.allowUnfree = true; };
    cfg = (pkgs.lib.evalModules {
      modules = [ f.nixModules.qlty { quantile-co.factory.qlty.exclude = [ "seeds/**" ]; } ];
      specialArgs = { inherit pkgs; };
    }).config.quantile-co.factory.qlty;
    in pkgs.linkFarm "qlty-test" [
      { name = "bin"; path = "\${pkgs.symlinkJoin { name = "qlty-test-bin"; paths = [ cfg.package pkgs.git ]; }}/bin"; }
      { name = "qlty.toml"; path = cfg.configFile; }
    ]`;
  const built = spawnSync(
    "nix",
    ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
    { encoding: "utf8", timeout: 180_000 },
  );
  expect(built.status, built.stderr).toBe(0);
  const out = built.stdout.trim();
  const bin = join(out, "bin");
  const repository = mkdtempSync(join(tmpdir(), "factory-qlty-"));
  const run = (command: string, args: readonly string[]) =>
    spawnSync(join(bin, command), args, {
      cwd: repository,
      env: { HOME: repository, PATH: bin, QLTY_TELEMETRY: "off" },
      encoding: "utf8",
      timeout: 60_000,
    });
  try {
    mkdirSync(join(repository, ".qlty"));
    copyFileSync(join(out, "qlty.toml"), join(repository, ".qlty/qlty.toml"));
    // Six parameters, one over Qlty's limit. The copy under dist is skipped
    // by the template, and the one under seeds by the repository's own list.
    const source =
      "export const sum = (a: number, b: number, c: number, d: number, e: number, f: number): number => a + b + c + d + e + f;\n";
    writeFileSync(join(repository, "sum.ts"), source);
    mkdirSync(join(repository, "dist"));
    writeFileSync(join(repository, "dist/sum.ts"), source);
    mkdirSync(join(repository, "seeds"));
    writeFileSync(join(repository, "seeds/sum.ts"), source);
    expect(run("git", ["init", "-q"]).status).toBe(0);
    const smells = run("qlty", [
      "smells",
      "--all",
      "--sarif",
      "--quiet",
      "--no-upgrade-check",
      "--no-cloud-config",
    ]);
    // Qlty exits 0 with smells, which is why the check counts the results.
    expect(smells.status, smells.stderr).toBe(0);
    const report = JSON.parse(smells.stdout) as {
      runs: { results: { ruleId: string; message: { text: string } }[] }[];
    };
    expect(
      report.runs[0]?.results.map(({ ruleId, message }) => [
        ruleId,
        message.text,
      ]),
    ).toEqual([
      [
        "qlty:function-parameters",
        "Function with many parameters (count = 6): sum",
      ],
    ]);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
}, 250_000);

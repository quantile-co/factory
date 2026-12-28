import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("allows a Namespace Vault ID as the Nix cache signing secret, and nothing else", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-gitleaks-config-"));
  try {
    const root = new URL("../../", import.meta.url);
    const built = spawnSync(
      "nix",
      [
        "eval",
        "--json",
        "--impure",
        "--expr",
        `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
          pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
          cfg = (pkgs.lib.evalModules {
            modules = [ f.nixModules.gitleaks ]; specialArgs = { inherit pkgs; };
          }).config.quantile-co.factory.gitleaks;
        in { config = "\${cfg.configFile}"; bin = "\${cfg.package}/bin/gitleaks"; }`,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (built.error) throw built.error;
    expect(built.status, built.stderr).toBe(0);
    const { config, bin } = JSON.parse(built.stdout) as {
      config: string;
      bin: string;
    };
    const leaks = (text: string) => {
      const dir = mkdtempSync(join(work, "scan-"));
      writeFileSync(join(dir, "file"), `${text}\n`);
      const result = spawnSync(
        bin,
        ["dir", "--no-banner", "--config", config, dir],
        {
          encoding: "utf8",
          timeout: 120_000,
        },
      );
      if (result.error) throw result.error;
      return result.status !== 0;
    };
    // Split so this file's own scan doesn't flag them. The default
    // generic-api-key rule flags this ID; the token is synthetic.
    const id = `"${"sec_"}${"nbsm8f42nk"}"`;
    const token = `"${"aB3dE5fG7hJ9"}${"kL1mN3pQ5rS7tU"}"`;
    expect(leaks(`          NIX_CACHE_SIGNING_SECRET: ${id}`)).toBe(false);
    expect(leaks(`              signingSecret = ${id};`)).toBe(false);
    expect(leaks(`              apiKey = ${id};`)).toBe(true);
    expect(leaks(`          NIX_CACHE_SIGNING_SECRET: ${token}`)).toBe(true);
    expect(leaks(`signingSecret = ${id}; token = ${token};`)).toBe(true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 150_000);

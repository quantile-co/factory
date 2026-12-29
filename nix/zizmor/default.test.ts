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

const workflow = (uses: string): string => `name: Check
on: push
permissions: {}
concurrency:
  group: check-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  all:
    name: All
    runs-on: ubuntu-24.04
    steps:
      - uses: ${uses}
        with:
          persist-credentials: false
`;

it("provides a zizmor whose config rejects an action named by a tag, with no host tools or network", () => {
  const root = new URL("../../", import.meta.url);
  const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = import f.inputs.nixpkgs { system = builtins.currentSystem; };
    cfg = (pkgs.lib.evalModules {
      modules = [ f.nixModules.zizmor ];
      specialArgs = { inherit pkgs; };
    }).config.quantile-co.factory.zizmor;
    in pkgs.linkFarm "zizmor-test" [
      { name = "bin"; path = "\${cfg.package}/bin"; }
      { name = "zizmor.yaml"; path = cfg.configFile; }
    ]`;
  const built = spawnSync(
    "nix",
    ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
    { encoding: "utf8", timeout: 300_000 },
  );
  expect(built.status, built.stderr).toBe(0);
  const out = built.stdout.trim();
  const repository = mkdtempSync(join(tmpdir(), "factory-zizmor-"));
  // The arguments factory check's zizmor check passes.
  const audit = (file: string) =>
    spawnSync(
      join(out, "bin/zizmor"),
      [
        "--offline",
        "--no-progress",
        "--quiet",
        "--pedantic",
        "--config",
        ".github/zizmor.yaml",
        "--",
        file,
      ],
      {
        cwd: repository,
        env: { HOME: repository, PATH: "" },
        encoding: "utf8",
        timeout: 60_000,
      },
    );
  try {
    mkdirSync(join(repository, ".github/workflows"), { recursive: true });
    copyFileSync(
      join(out, "zizmor.yaml"),
      join(repository, ".github/zizmor.yaml"),
    );
    writeFileSync(
      join(repository, ".github/workflows/pinned.yaml"),
      workflow(
        "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      ),
    );
    // zizmor's own default lets GitHub's actions go by tag.
    writeFileSync(
      join(repository, ".github/workflows/tagged.yaml"),
      workflow("actions/checkout@v7"),
    );
    const pinned = audit(".github/workflows/pinned.yaml");
    expect(pinned.status, pinned.stdout + pinned.stderr).toBe(0);
    const tagged = audit(".github/workflows/tagged.yaml");
    // 14: a finding of high severity.
    expect(tagged.status, tagged.stdout + tagged.stderr).toBe(14);
    expect(tagged.stdout).toContain("error[unpinned-uses]");
    expect(tagged.stdout).toContain(".github/workflows/tagged.yaml:12");
    // The pedantic setting asks for a reason beside each permission.
    writeFileSync(
      join(repository, ".github/workflows/unexplained.yaml"),
      workflow(
        "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      ).replace("permissions: {}", "permissions:\n  issues: write"),
    );
    const unexplained = audit(".github/workflows/unexplained.yaml");
    expect(
      unexplained.status,
      unexplained.stdout + unexplained.stderr,
    ).not.toBe(0);
    expect(unexplained.stdout).toContain("[undocumented-permissions]");
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
}, 400_000);

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("installs the packed package with no dependencies, its declarations and a working factory command", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-packed-"));
  try {
    const archive = join(root, "transport.tgz");
    execFileSync("pnpm", ["pack", "--out", archive], {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
    });
    // A pinned command's lockfile hash covers every byte only without dependencies.
    const manifest = JSON.parse(
      execFileSync("tar", ["-xzOf", archive, "package/package.json"], {
        encoding: "utf8",
      }),
    );
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ])
      expect(manifest[field]).toBeUndefined();
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: { "@quantile-co/factory": "file:transport.tgz" },
      }),
    );
    execFileSync(
      "pnpm",
      [
        "install",
        "--prefer-offline",
        "--ignore-scripts",
        "--no-frozen-lockfile",
      ],
      { cwd: root, stdio: "pipe" },
    );
    writeFileSync(
      join(root, "consumer.mts"),
      `
      import { check, type RepoOptions } from "@quantile-co/factory/repo";
      export function run(options: RepoOptions): void {
        check(options);
      }
    `,
    );
    const modules = fileURLToPath(
      new URL("../../node_modules/", import.meta.url),
    );
    execFileSync(
      join(modules, ".bin/tsc"),
      [
        "--strict",
        "--noEmit",
        "--module",
        "NodeNext",
        "--types",
        "node",
        "--typeRoots",
        join(modules, "@types"),
        "consumer.mts",
      ],
      { cwd: root },
    );
    // Repositories run checks through the bin; light CLIs import the library.
    const repoHelp = spawnSync(
      join(root, "node_modules/.bin/factory"),
      ["check", "--help"],
      { cwd: root, encoding: "utf8" },
    );
    expect(repoHelp.status, repoHelp.stderr).toBe(0);
    expect(repoHelp.stdout).toContain("--skip");
    const repo = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const { check, fix, checkNames } = await import("@quantile-co/factory/repo"); if (typeof check !== "function" || typeof fix !== "function" || !checkNames.includes("semgrep")) process.exit(1);',
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(repo.status, repo.stderr).toBe(0);
    // Each repository's .amp/plugins/factory.ts re-exports the plugin; Amp
    // runs it with Bun, but the bundle must load under plain Node too.
    const plugin = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const { default: plugin, description } = await import("@quantile-co/factory/amp"); if (typeof plugin !== "function" || typeof description !== "string") process.exit(1);',
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(plugin.status, plugin.stderr).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

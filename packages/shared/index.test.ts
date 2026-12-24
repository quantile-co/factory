import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("installs the packed library with no dependencies, its declarations and the brand assets and skill", () => {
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
        dependencies: { "@quantile-co/factory-shared": "file:transport.tgz" },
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
      import { check, type RepoOptions } from "@quantile-co/factory-shared/check";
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
    // Downstream CLIs import the checks and Check squared's rule, sites copy
    // the committed brand assets, and agents install the brand skill.
    const library = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const { check, checkNames } = await import("@quantile-co/factory-shared/check"); const { isCheckSquaredFile } = await import("@quantile-co/factory-shared/check/squared"); if (typeof check !== "function" || !checkNames.includes("semgrep") || !isCheckSquaredFile("package.json")) process.exit(1);',
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(library.status, library.stderr).toBe(0);
    const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
    expect(files).toContain("package/brand/wordmark-light.svg");
    expect(files).toContain("package/skills/quantile-brand/SKILL.md");
    expect(files).toContain("package/skills/quantile-brand/generate.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

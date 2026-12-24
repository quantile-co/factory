import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("packs a plugin that a repository's .amp/plugins/factory.ts type-checks against", () => {
  const root = mkdtempSync(join(tmpdir(), "factory-amp-packed-"));
  try {
    const archive = join(root, "transport.tgz");
    execFileSync("pnpm", ["pack", "--out", archive], {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
    });
    const manifest = JSON.parse(
      execFileSync("tar", ["-xzOf", archive, "package/package.json"], {
        encoding: "utf8",
      }),
    );
    expect(manifest.dependencies).toBeUndefined();
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: { "@quantile-co/factory-amp": "file:transport.tgz" },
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
    // The file every downstream repository commits, checked the way their
    // tsconfig checks it.
    writeFileSync(
      join(root, "factory.ts"),
      `export { default, description } from "@quantile-co/factory-amp";\nimport { description } from "@quantile-co/factory-amp";\nexport const length: number = description.length;\n`,
    );
    execFileSync(
      fileURLToPath(new URL("../../node_modules/.bin/tsc", import.meta.url)),
      [
        "--strict",
        "--noEmit",
        "--skipLibCheck",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        "--types",
        "",
        "factory.ts",
      ],
      { cwd: root },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

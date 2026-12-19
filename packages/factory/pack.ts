#!/usr/bin/env node
// Test and pack @quantile-co/factory into dist/npm with its SHA-256 digest:
//   tsx packages/factory/pack.ts
// Build holds no registry credential; a GitHub-hosted job stages these bytes
// with packages/factory/stage.ts. Both scripts are Factory's release path and
// are not part of the published package.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommandFailure } from "@quantile-co/factory-github";
import { withNixCache } from "@quantile-co/factory-namespace";

const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => abort.abort());
try {
  await withNixCache(
    async (taskEnvironment) => {
      const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
        encoding: "utf8",
        env: taskEnvironment,
      }).trim();
      const output = join(root, "dist", "npm");
      rmSync(output, { recursive: true, force: true });
      const result = spawnSync("pnpm", ["run", "factory:pack"], {
        cwd: root,
        env: taskEnvironment,
        stdio: "inherit",
      });
      if (result.error) throw result.error;
      if (result.status !== 0)
        throw new CommandFailure(result.status ?? 1, "factory:pack failed");
      execFileSync("git", ["diff", "--exit-code", "HEAD"], {
        cwd: root,
        env: taskEnvironment,
        stdio: "inherit",
      });
      // The package manifest has a version.
      const { version } = JSON.parse(
        readFileSync(join(root, "packages", "factory", "package.json"), "utf8"),
      ) as { version: string };
      const file = `factory-${version}.tgz`;
      const sha256 = createHash("sha256")
        .update(readFileSync(join(output, file)))
        .digest("hex");
      writeFileSync(join(output, `${file}.sha256`), `${sha256}  ${file}\n`);
      console.log(`Packed ${file} (sha256 ${sha256})`);
      // The release and stage jobs check the bytes they receive against this.
      const outputs = process.env.GITHUB_OUTPUT ?? "";
      if (outputs !== "")
        appendFileSync(
          outputs,
          `tag=factory-v${version}\nfile=${file}\nsha256=${sha256}\n`,
        );
    },
    process.env,
    abort.signal,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = abort.signal.aborted
    ? 130
    : error instanceof CommandFailure
      ? error.exitCode
      : 1;
}

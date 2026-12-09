#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommandFailure } from "@quantile-co/factory-github";
import { withNixCache } from "@quantile-co/factory-namespace";
import { Command, Option } from "commander";
import { syncCodeQuality } from "../../packages/github/src/code-quality.ts";

const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => abort.abort());
const program = new Command()
  .name("factory-github")
  .description(
    "Repository checks, tests and package builds; use approved workflows.",
  );
program
  .command("build")
  .addOption(
    new Option("--npm-package <package>", "Package to pack")
      .choices(["github", "namespace"])
      .env("NPM_PACKAGE")
      .default("github"),
  )
  // Test and pack one package into dist/npm with its SHA-256 digest. Build
  // holds no registry credential; a GitHub-hosted job stages these bytes.
  .action(async (options: Readonly<{ npmPackage: string }>) =>
    withNixCache(
      async (taskEnvironment) => {
        const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
          encoding: "utf8",
          env: taskEnvironment,
        }).trim();
        const output = join(root, "dist", "npm");
        rmSync(output, { recursive: true, force: true });
        const task = `${options.npmPackage}:pack`;
        const result = spawnSync("pnpm", ["run", task], {
          cwd: root,
          env: taskEnvironment,
          stdio: "inherit",
        });
        if (result.error) throw result.error;
        if (result.status !== 0)
          throw new CommandFailure(result.status ?? 1, `${task} failed`);
        execFileSync("git", ["diff", "--exit-code", "HEAD"], {
          cwd: root,
          env: taskEnvironment,
          stdio: "inherit",
        });
        // Every Factory package manifest has a version.
        const { version } = JSON.parse(
          readFileSync(
            join(root, "packages", options.npmPackage, "package.json"),
            "utf8",
          ),
        ) as { version: string };
        const file = `factory-${options.npmPackage}-${version}.tgz`;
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
            `tag=factory-${options.npmPackage}-v${version}\nfile=${file}\nsha256=${sha256}\n`,
          );
      },
      process.env,
      abort.signal,
    ),
  );
program
  .command("code-quality")
  .description("Sync open GitHub Code Quality findings to one tracking issue")
  .action(async () => {
    const result = await syncCodeQuality({
      repository: process.env.GITHUB_REPOSITORY ?? "",
      token: process.env.GH_TOKEN ?? "",
      apiUrl: process.env.GITHUB_API_URL,
      serverUrl: process.env.GITHUB_SERVER_URL,
    });
    console.log(`Code Quality tracking issue: ${result}`);
  });
// Check and Test share the Nix cache wrapper; Test runs the checks first.
for (const task of ["check", "test"])
  program.command(task).action(async () =>
    withNixCache(
      async (environment) => {
        await new Promise<void>((resolve, reject) => {
          const child = spawn("pnpm", ["run", task], {
            env: environment,
            stdio: "inherit",
            signal: abort.signal,
          });
          let failure: Error | undefined;
          child.on("error", (error) => {
            failure = error;
          });
          child.on("close", (code) => {
            if (code === 0 && !failure) resolve();
            else
              reject(
                failure ?? new CommandFailure(code ?? 1, `${task} failed`),
              );
          });
        });
      },
      process.env,
      abort.signal,
    ),
  );

try {
  await program.parseAsync();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = abort.signal.aborted
    ? 130
    : error instanceof CommandFailure
      ? error.exitCode
      : 1;
}

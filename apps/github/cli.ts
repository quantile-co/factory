#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
    new Option("--npm-token <token>", "Stage-only credential; prefer NPM_TOKEN")
      .env("NPM_TOKEN")
      .makeOptionMandatory(),
  )
  .addOption(
    new Option("--npm-package <package>", "Release selection")
      .choices(["github", "namespace"])
      .env("NPM_PACKAGE")
      .default("github"),
  )
  .action((options: { npmToken: string; npmPackage: string }) =>
    withNixCache(
      async (taskEnvironment) => {
        const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
          encoding: "utf8",
          env: taskEnvironment,
        }).trim();
        const buildEnvironment = { ...taskEnvironment };
        delete buildEnvironment.NPM_TOKEN;
        delete buildEnvironment.NPM_PACKAGE;
        delete buildEnvironment.NPM_CONFIG_USERCONFIG;
        delete buildEnvironment.npm_config_userconfig;
        const run = (task: string, env: NodeJS.ProcessEnv) => {
          const result = spawnSync("pnpm", ["run", task], {
            cwd: root,
            env,
            stdio: "inherit",
          });
          if (result.error) throw result.error;
          if (result.status !== 0)
            throw new CommandFailure(result.status ?? 1, `${task} failed`);
        };
        run(`${options.npmPackage}:pack`, buildEnvironment);
        execFileSync("git", ["diff", "--exit-code", "HEAD"], {
          cwd: root,
          env: buildEnvironment,
          stdio: "inherit",
        });
        const directory = mkdtempSync(join(tmpdir(), "factory-npm-"));
        try {
          const config = join(directory, "npmrc");
          writeFileSync(
            config,
            `//registry.npmjs.org/:_authToken=\${NPM_TOKEN}\n`,
            {
              mode: 0o600,
            },
          );
          run(`${options.npmPackage}:stage`, {
            ...buildEnvironment,
            NPM_TOKEN: options.npmToken,
            NPM_CONFIG_USERCONFIG: config,
          });
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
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
  program.command(task).action(() =>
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

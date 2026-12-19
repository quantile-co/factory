#!/usr/bin/env node
import { spawn } from "node:child_process";
import { CommandFailure, syncCodeQuality } from "@quantile-co/factory-github";
import { withNixCache } from "@quantile-co/factory-namespace";
import { Command } from "commander";

const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => abort.abort());
const program = new Command()
  .name("factory-github")
  .description(
    "Repository checks and tests with the workflow caches; use approved workflows.",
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

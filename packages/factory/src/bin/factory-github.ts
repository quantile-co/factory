#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  build,
  CommandFailure,
  processRunner,
  syncCodeQuality,
} from "@quantile-co/factory-github";
import { withNixCache } from "@quantile-co/factory-namespace";
import { Command, Option } from "commander";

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
  .description("Track open GitHub Code Quality findings in one issue")
  .action(async () => {
    const result = await syncCodeQuality({
      repository: process.env.GITHUB_REPOSITORY ?? "",
      token: process.env.GH_TOKEN ?? "",
      apiUrl: process.env.GITHUB_API_URL,
      serverUrl: process.env.GITHUB_SERVER_URL,
    });
    console.log(`Code Quality tracking issue: ${result}`);
  });
async function runTask(
  task: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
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
      else reject(failure ?? new CommandFailure(code ?? 1, `${task} failed`));
    });
  });
}
// Check and Test share the Nix cache wrapper; Test runs the checks first.
for (const task of ["check", "test"])
  program
    .command(task)
    .action(async () =>
      withNixCache(
        async (environment) => runTask(task, environment),
        process.env,
        abort.signal,
      ),
    );
// Build runs the tests, then writes what the Push jobs push. It holds no
// OIDC token: on main the output goes into the archive Sign checks, signs and
// hands to the Push jobs; elsewhere it stays in dist/build.
program
  .command("build")
  .description("Test, then pack the npm package and build daemon images")
  .option("--npm <directory>", "package directory to pack for Push > npm")
  .addOption(
    new Option(
      "--daemon <name=installable>",
      "daemon image to build for Push > VCR",
    )
      .default([])
      .argParser((value: string, previous: readonly string[]) => [
        ...previous,
        value,
      ]),
  )
  .action(
    async (options: {
      readonly npm?: string;
      readonly daemon: readonly string[];
    }) =>
      withNixCache(
        async (environment) => {
          await runTask("test", environment);
          const execute = processRunner(environment);
          const root = await execute("git", ["rev-parse", "--show-toplevel"]);
          const unsigned = process.env.QUANTILE_CACHE_UNSIGNED_DIR ?? "";
          await build(
            {
              root,
              output:
                unsigned === "" ? `${root}/dist/build` : `${unsigned}/push`,
              npm: options.npm,
              daemons: options.daemon.map((value) => {
                const [name = "", installable = ""] = value.split(/=(.*)/s);
                return { name, installable };
              }),
              signal: abort.signal,
            },
            execute,
          );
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

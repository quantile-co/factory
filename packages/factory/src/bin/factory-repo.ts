#!/usr/bin/env node
import { CommandFailure } from "@quantile-co/factory-github";
import { Command } from "commander";
import { check, checkNames, fix, fixNames, type RepoOptions } from "../repo.ts";

const program = new Command()
  .name("factory-repo")
  .description(
    "Repository checks and fixes; each runs only when its config file exists.",
  );
for (const [name, action, names] of [
  ["check", check, checkNames],
  ["fix", fix, fixNames],
] as const)
  program
    .command(name)
    .description(`Run ${names.join(", ")}`)
    .argument("[paths...]", "pathspecs for the one task --only names")
    .option("--only <task>", "run only this task")
    .option("--skip <tasks...>", "leave these tasks out")
    .action((paths: readonly string[], options: Omit<RepoOptions, "paths">) =>
      action({ ...options, paths }),
    );

try {
  await program.parseAsync();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof CommandFailure ? error.exitCode : 1;
}

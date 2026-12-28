// `factory test [kind] [--coverage | --mutation]`: run the repository's
// tests of one kind, or of every kind, with Vitest, or their mutation run
// with Stryker. Each kind has its own config file in the repository's root,
// which holds its gate.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProcessTool } from "@quantile-co/factory-runner/adapters/process-tool.ts";
import { nodeTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { ToolNotInstalled } from "@quantile-co/factory-runner/types/tool-not-installed.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { Command, InvalidArgumentError } from "commander";
import { Bubblewrap } from "../adapters/bubblewrap.ts";
import { run } from "../services/run.ts";
import {
  type Kind,
  type Mode,
  parseKind,
  type Step,
} from "../types/selection.ts";

interface Options {
  readonly coverage?: boolean;
  readonly mutation?: boolean;
}

function mode({ coverage = false, mutation = false }: Options): Mode {
  if (coverage && mutation)
    throw new AppError(
      "invalid",
      "--coverage and --mutation are two runs; pass one",
    );
  if (mutation) return "mutation";
  return coverage ? "coverage" : "run";
}

// Runs a step from the repository's root with the dev dependency the
// repository installs.
function execute(root: string, step: Step): void {
  const repository = { exists: (path: string) => existsSync(join(root, path)) };
  const tool = new ProcessTool(root, { ...process.env, ...step.env });
  try {
    nodeTool(
      { repository, tool: step.sandboxed ? new Bubblewrap(tool, root) : tool },
      step.command,
      step.args,
    );
  } catch (error) {
    if (!(error instanceof ToolNotInstalled)) throw error;
    throw new AppError(
      "failed",
      error.command === "bwrap"
        ? "bwrap (Bubblewrap) is not installed. This mutation run changes code that deletes and writes files, so it runs only inside a sandbox, on Linux"
        : `${error.command} is not installed; add it to the root package.json's devDependencies`,
      { cause: error },
    );
  }
}

export const testCommand: Command = new Command("test")
  .description(
    "Run the tests: unit, integration and system, or one kind. all is every test in one run, to measure them together.",
  )
  .argument("[kind]", "unit, integration, system or all", (value: string) => {
    try {
      return parseKind(value);
    } catch (error) {
      throw new InvalidArgumentError(
        error instanceof Error ? error.message : String(error),
      );
    }
  })
  .option("--coverage", "also fail below the kind's coverage gate")
  .option(
    "--mutation",
    "run the kind's mutation tests instead; all but unit run in a sandbox",
  )
  .action((kind: Kind | undefined, options: Options) => {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim();
    run(
      { execute: (step) => execute(root, step), log: console.log },
      { kind, mode: mode(options) },
    );
  });

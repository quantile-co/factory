// `factory test [kind] [--coverage | --mutation]`: run the repository's
// tests of one kind, or of every kind, with Vitest, or their mutation run
// with Stryker. Each kind has its own config file in the repository's root,
// which holds its gate. A repository with Python then runs the same kind
// with pytest, coverage.py or mutmut, from the uv workspace's environment.
// `factory test e2e [--tool <name>] [--coverage]` runs the E2E tools the
// repository has set up against its built product.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProcessTool } from "@quantile-co/factory-runner/adapters/process-tool.ts";
import {
  nodeTool,
  pythonTool,
} from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { ToolNotInstalled } from "@quantile-co/factory-runner/types/tool-not-installed.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { Command, InvalidArgumentError } from "commander";
import { Bubblewrap } from "../adapters/bubblewrap.ts";
import { findE2eTools } from "../adapters/find-e2e-tools.ts";
import { findUnmutatedKinds } from "../adapters/find-unmutated-kinds.ts";
import { readPythonTests } from "../adapters/read-python-tests.ts";
import { readMutmutStats } from "../adapters/read-test-reports.ts";
import { totalPythonMutationScore } from "../services/read-test-numbers.ts";
import { run } from "../services/run.ts";
import {
  type E2eTool,
  type Kind,
  type Mode,
  parseE2eTool,
  parseKind,
  type Step,
} from "../types/selection.ts";

interface Options {
  readonly coverage?: boolean;
  readonly mutation?: boolean;
  readonly tool?: E2eTool;
}

/** Turns a value the command line refuses into commander's own error. */
function parsed<Value>(parse: (value: string) => Value) {
  return (value: string): Value => {
    try {
      return parse(value);
    } catch (error) {
      throw new InvalidArgumentError(
        error instanceof Error ? error.message : String(error),
      );
    }
  };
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

/** Where the tool a step lacks comes from. */
function source(step: Step, command: string): string {
  if (command === "bwrap")
    return "bwrap (Bubblewrap) is not installed. This mutation run changes code that deletes and writes files, so it runs only inside a sandbox, on Linux";
  if (command === "uv")
    return "uv is not installed; Factory's dev shell has it";
  return step.from === "python"
    ? `${command} is not installed; add factory-python to the dev dependencies of the root pyproject.toml`
    : `${command} is not installed; add it to the root package.json's devDependencies`;
}

// Runs a step from the repository's root, or the step's own folder, with
// the dev dependency the repository installs.
function execute(root: string, step: Step): void {
  const repository = { exists: (path: string) => existsSync(join(root, path)) };
  const tool = new ProcessTool(root, { ...process.env, ...step.env });
  const project = {
    repository,
    tool: step.sandboxed ? new Bubblewrap(tool, root) : tool,
  };
  try {
    if (step.from === "python")
      pythonTool(
        project,
        step.command,
        step.args,
        step.directory === undefined ? {} : { directory: step.directory },
      );
    else nodeTool(project, step.command, step.args);
  } catch (error) {
    if (!(error instanceof ToolNotInstalled)) throw error;
    throw new AppError("failed", source(step, error.command), { cause: error });
  }
}

function pythonMutationScore(root: string): number | undefined {
  const exported = readMutmutStats(root);
  return exported.length === 0 ? undefined : totalPythonMutationScore(exported);
}

export const testCommand: Command = new Command("test")
  .description(
    "Run the tests: unit, integration and system, or one kind. all is every test in one run, to measure them together. e2e drives the built product.",
  )
  .argument(
    "[kind]",
    "unit, integration, system, all or e2e",
    parsed(parseKind),
  )
  .option("--coverage", "also fail below the kind's coverage gate")
  .option(
    "--mutation",
    "run the kind's mutation tests instead; all but unit run in a sandbox",
  )
  .option(
    "--tool <name>",
    "with e2e, only bombadil, schemathesis or playwright",
    parsed(parseE2eTool),
  )
  .action((kind: Kind | undefined, options: Options) => {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim();
    run(
      {
        execute: (step) => {
          execute(root, step);
        },
        python: readPythonTests(root),
        e2e: findE2eTools(root),
        nothingToMutate: findUnmutatedKinds(root),
        pythonMutationScore: () => pythonMutationScore(root),
        log: console.log,
      },
      { kind, mode: mode(options), tool: options.tool },
    );
  });

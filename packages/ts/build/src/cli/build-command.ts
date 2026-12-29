// `factory build config [--check]`: write the lists that are worked out from
// the repository's packages. `factory build codecharta`: build one CodeCharta
// map of the repository, with the numbers of our other tools on top.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProcessTool } from "@quantile-co/factory-runner/adapters/process-tool.ts";
import {
  type Project,
  readPythonModule,
} from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { ToolNotInstalled } from "@quantile-co/factory-runner/types/tool-not-installed.ts";
import { testNumbers } from "@quantile-co/factory-test/cli/test-numbers.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { Command } from "commander";
import { CodeCharta } from "../adapters/codecharta.ts";
import { findTypeScriptPackages } from "../adapters/find-typescript-packages.ts";
import {
  importNumbers,
  type Measured,
  qltyNumbers,
  syntaxNumbers,
  typedNumbers,
  typeNumbers,
} from "../adapters/measure-repository.ts";
import {
  listPathAliases,
  pathsFile,
  writePathAliases,
} from "../services/list-path-aliases.ts";

/** Where each tool a build command runs comes from. */
const sources: Readonly<Record<string, string>> = {
  ccsh: "CodeCharta's ccsh is not installed; Factory's dev shell has it",
  qlty: "qlty is not installed; Factory's dev shell has it",
  taplo: "taplo is not installed; Factory's dev shell has it",
  uv: "uv is not installed; Factory's dev shell has it",
  depcruise:
    "depcruise is not installed; add dependency-cruiser to the root package.json's devDependencies",
  typescript:
    "typescript is not installed; add it to the root package.json's devDependencies",
  factory_build:
    "factory-python is not installed; add it to the dev dependencies of the root pyproject.toml",
};

/** Run a command's work, and say where a tool it lacks comes from. */
function withTools<Result>(work: () => Result): Result {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof ToolNotInstalled)) throw error;
    throw new AppError(
      "failed",
      sources[error.command] ?? `${error.command} is not installed`,
      { cause: error },
    );
  }
}

function project(root: string): Project {
  return {
    repository: { exists: (path) => existsSync(join(root, path)) },
    tool: new ProcessTool(root, process.env),
  };
}

function repositoryRoot(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
}

/** The path aliases: one for each package in packages/ts. */
function pathAliases(root: string, check: boolean): void {
  const file = join(root, pathsFile);
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  const after = writePathAliases(listPathAliases(findTypeScriptPackages(root)));
  if (after === before) return;
  if (check)
    throw new AppError(
      "failed",
      `${pathsFile} is out of date. Run: factory build config`,
    );
  writeFileSync(file, after);
}

/**
 * The lists Import Linter and Ruff need from the Python packages, which
 * Factory's Python writes into pyproject.toml and ruff.toml. It prints the
 * files it changed, and Taplo then gives those the repository's TOML layout.
 * A repository without Python has none.
 */
function pythonLists(root: string, check: boolean): void {
  const python = project(root);
  if (!python.repository.exists("pyproject.toml")) return;
  const changed = readPythonModule(
    python,
    "factory_build.cli.generate_config",
    check ? ["--check"] : [],
  )
    .split("\n")
    .filter((file) => file !== "");
  if (changed.length === 0) return;
  python.tool.run("taplo", [
    "format",
    ...(python.repository.exists("taplo.toml")
      ? ["--config", "taplo.toml"]
      : []),
    ...changed,
  ]);
}

/**
 * Write every generated list of the repository at `root`, or with `check`
 * write nothing and fail when one is out of date. The factory command gives
 * this to `factory check` for its build-config check.
 */
export function buildConfig(root: string, check = true): void {
  withTools(() => {
    pathAliases(root, check);
    pythonLists(root, check);
  });
}

const count = ({ typescript, python }: Measured): string =>
  `${typescript.length} TypeScript files and ${python.length} Python files`;

const both = ({ typescript, python }: Measured) => [...typescript, ...python];

function codecharta(root: string, log: (message: string) => void): void {
  const measured = project(root);
  const charta = new CodeCharta(measured.tool, root);
  charta.keepPrevious();
  charta.analyse();
  charta.words();

  const imports = importNumbers(measured);
  charta.add("imports", both(imports));
  log(`Import numbers for ${count(imports)}.`);

  const qlty = qltyNumbers(measured);
  charta.add("qlty", qlty);
  log(`Qlty numbers for ${qlty.length} files.`);

  const syntax = syntaxNumbers(root, measured);
  charta.add("syntax", both(syntax));
  log(`Syntax numbers for ${count(syntax)}.`);

  const types = typeNumbers(measured);
  charta.add("types", types);
  log(`Type numbers for ${types.length} Python files.`);

  const typed = typedNumbers(root, measured);
  charta.add("typed", both(typed));
  // Not a column of the map, which has one row for each file.
  charta.write(
    "table-uses.csv",
    `${[
      "table,domain,references",
      ...typed.tableUses.map(
        (use) => `${use.table},${use.domain},${use.references}`,
      ),
    ].join("\n")}\n`,
  );
  log(`Typed numbers for ${count(typed)}.`);

  const tests = testNumbers(root);
  charta.add("tests", tests.rows);
  log(`Test numbers for ${tests.rows.length} files.`);
  if (tests.slowest.length > 0)
    log(
      `The slowest test files:\n${tests.slowest.map((row) => `  ${row.test_seconds} s  ${row.path}`).join("\n")}`,
    );

  log(`The map is ${charta.finish()}. Open it at https://codecharta.com`);
}

export const buildCommand: Command = new Command("build")
  .description("Write what is worked out from the repository's own code.")
  .addCommand(
    new Command("config")
      .description(
        `Write the generated lists: the path aliases in ${pathsFile}, and in a repository with Python the lists Import Linter and Ruff need.`,
      )
      .option("--check", "write nothing; fail when a list is out of date")
      .action((options: { readonly check?: boolean }) => {
        buildConfig(repositoryRoot(), options.check === true);
      }),
  )
  .addCommand(
    new Command("codecharta")
      .description(
        "Build one CodeCharta map of the repository in .codecharta/, with numbers from Dependency Cruiser, Qlty, the TypeScript compiler, the test reports and, with Python, its import graph and mypy.",
      )
      .action(() => {
        withTools(() => {
          codecharta(repositoryRoot(), console.log);
        });
      }),
  );

// The numbers of every source file in the repository, each from the tool
// that knows them: Dependency Cruiser, Qlty, the TypeScript compiler, and
// for Python the repository's own environment. A repository without Python
// has no Python rows.
import { readFileSync } from "node:fs";
import {
  type Project,
  readNodeTool,
  readPythonModule,
} from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { Tool } from "@quantile-co/factory-runner/services/tool.ts";
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import {
  type CruisedModule,
  measureImports,
} from "../services/measure-imports.ts";
import {
  measureQlty,
  type QltySmell,
  type QltyStats,
} from "../services/measure-qlty.ts";
import { measureSyntax } from "./measure-syntax.ts";
import { measureTypes } from "./measure-types.ts";
import {
  measureTableUses,
  measureUses,
  type TableUse,
} from "./measure-uses.ts";
import { readProgram, sourceFiles } from "./typescript-program.ts";

interface Row {
  readonly path: string;
}

/** The rows of one table of numbers, by the language of the file. */
export interface Measured {
  readonly typescript: readonly Row[];
  readonly python: readonly Row[];
}

/** What one of Factory's Python modules prints: one row for each file. */
function python(project: Project, name: string): readonly Row[] {
  if (!project.repository.exists("pyproject.toml")) return [];
  const printed = readPythonModule(project, `factory_build.cli.${name}`, []);
  // Each module prints a JSON list of rows that have a path.
  return JSON.parse(printed) as Row[];
}

/** Who imports each file and what it imports. */
export function importNumbers(project: Project): Measured {
  const { repository } = project;
  const folders = ["apps/ts", "packages/ts"].filter(repository.exists);
  const config = ".dependency-cruiser.ts";
  const printed =
    folders.length === 0
      ? '{ "modules": [] }'
      : readNodeTool(project, "depcruise", [
          ...(repository.exists(config) ? ["--config", config] : []),
          "--metrics",
          "--output-type",
          "json",
          "--",
          ...folders,
        ]);
  // Dependency Cruiser's JSON report lists every module it read.
  const cruised = JSON.parse(printed) as { modules: CruisedModule[] };
  return {
    typescript: measureImports(cruised.modules),
    python: python(project, "measure_imports"),
  };
}

/** Qlty reports nothing home; its upgrade check and cloud config are flags. */
function qlty(tool: Tool, args: readonly string[]): string {
  const { status, stdout } = tool.capture(
    "qlty",
    [...args, "--all", "--quiet", "--no-upgrade-check", "--no-cloud-config"],
    { env: { QLTY_TELEMETRY: "off" } },
  );
  if (status !== 0) throw new CommandFailure(status, "qlty failed");
  return stdout;
}

/**
 * What Qlty measures that CodeCharta does not: cognitive complexity,
 * cohesion, duplication and a count of each kind of smell. Tests are left
 * out. Qlty measures both languages in one run.
 */
export function qltyNumbers({ tool }: Project): readonly Row[] {
  const metrics = qlty(tool, ["metrics", "--json", "--exclude-tests"]);
  // Qlty's JSON report has one entry for each file, folder and function.
  const { stats } = JSON.parse(metrics) as { stats: QltyStats[] };
  // Qlty's SARIF report has one run, with one result for each smell.
  const report = JSON.parse(qlty(tool, ["smells", "--sarif"])) as {
    runs: { results: QltySmell[] }[];
  };
  return measureQlty(stats, report.runs[0]?.results ?? []);
}

/**
 * Counts from the syntax tree of each file, for rules no tool measures:
 * where interfaces are declared, where adapters are built, where the
 * environment, the clock and chance are read. `root` is the repository's.
 */
export function syntaxNumbers(root: string, project: Project): Measured {
  return {
    typescript: sourceFiles(root).map((file) =>
      measureSyntax(file.slice(root.length + 1), readFileSync(file, "utf8")),
    ),
    python: python(project, "measure_syntax"),
  };
}

/**
 * How precisely each Python file is typed, from mypy's own report. There is
 * no TypeScript column: TypeScript has no such report, and Oxlint already
 * refuses `any`.
 */
export function typeNumbers(project: Project): readonly Row[] {
  return python(project, "measure_types");
}

/** What the types say about each file, and which domain names which table. */
export interface Typed extends Measured {
  readonly tableUses: readonly TableUse[];
}

/**
 * What needs the type of an expression, which the syntax alone does not
 * give. The TypeScript compiler checks the whole repository once; on the
 * Python side mypy's daemon does.
 */
export function typedNumbers(root: string, project: Project): Typed {
  const { program, files } = readProgram(root);
  const uses = new Map(
    measureUses(program, files).map((each) => [each.path, each]),
  );
  return {
    typescript: [...files].map(([path, file]) => ({
      ...measureTypes(program, file, path),
      ...uses.get(path),
    })),
    python: python(project, "measure_adapter_calls"),
    tableUses: measureTableUses(program, files),
  };
}

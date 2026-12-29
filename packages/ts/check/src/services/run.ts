// `factory check`: run the checks the repository's factory.json lists, in
// the catalog's order, and stop at the first failure. A tool's own config
// file only configures it; factory.json alone decides what runs.
import type { Tool } from "@quantile-co/factory-runner/services/tool.ts";
import { ToolNotInstalled } from "@quantile-co/factory-runner/types/tool-not-installed.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { type Check, listedChecks, type Selection } from "../types/check.ts";
import { factoryConfigFile } from "../types/protected-files.ts";
import type { Repository } from "./repository.ts";

/** What a check runs with. */
interface CheckContext {
  readonly repository: Repository;
  readonly tool: Tool;
  /** The pathspecs to check: the command's, or the check's own defaults. */
  readonly paths: readonly string[];
  /** How the files check verifies the repository's managed files. */
  readonly files?: (root: string) => void;
  /** How the build-config check verifies the repository's generated lists. */
  readonly buildConfig?: (root: string) => void;
  /** How the python-rules check verifies the generated Python rule lists. */
  readonly pythonRules?: (root: string) => void;
  readonly log: (message: string) => void;
}

export type RepositoryCheck = Check<CheckContext>;

export interface RunDeps extends Omit<CheckContext, "paths"> {
  /** Every check there is, in the order they run. */
  readonly catalog: readonly RepositoryCheck[];
}

/** The checks `selection` runs: the one it names, or every listed one. */
function selected(
  catalog: readonly RepositoryCheck[],
  repository: Repository,
  selection: Selection,
): readonly RepositoryCheck[] {
  const { only, paths = [] } = selection;
  const names = catalog.map(({ name }) => name);
  const chosen = catalog.find(({ name }) => name === only);
  if (only !== undefined && chosen === undefined)
    throw new AppError(
      "invalid",
      `Unknown check ${only}; expected one of ${names.join(", ")}`,
    );
  if (paths.length > 0 && chosen?.paths === undefined)
    throw new AppError(
      "invalid",
      only === undefined
        ? "Paths need one check name"
        : `${only} takes no paths`,
    );
  const listed = listedChecks(repository.read(factoryConfigFile), names);
  if (only !== undefined && !listed.has(only))
    throw new AppError(
      "invalid",
      `${only} is not listed in ${factoryConfigFile}`,
    );
  return chosen === undefined
    ? catalog.filter(({ name }) => listed.has(name))
    : [chosen];
}

export function run(deps: RunDeps, selection: Selection = {}): void {
  const { catalog, ...context } = deps;
  const { paths = [] } = selection;
  for (const check of selected(catalog, context.repository, selection)) {
    try {
      check.run({
        ...context,
        paths: paths.length > 0 ? paths : (check.paths ?? []),
      });
    } catch (error) {
      if (!(error instanceof ToolNotInstalled)) throw error;
      throw new AppError(
        "failed",
        `${error.command} is not installed; install it or remove ${check.name} from ${factoryConfigFile}`,
        { cause: error },
      );
    }
  }
}

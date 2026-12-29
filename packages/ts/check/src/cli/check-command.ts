import { ProcessTool } from "@quantile-co/factory-runner/adapters/process-tool.ts";
// `factory check [paths...] --only <check>`: run the checks the
// repository's factory.json lists, and stop at the first failure.
import { Command, InvalidArgumentError } from "commander";
import { checkCatalog, checkNames } from "../adapters/check-catalog.ts";
import { GitRepository } from "../adapters/git-repository.ts";
import { run } from "../services/run.ts";

/**
 * What three checks need from other domains. The factory command passes
 * these in, so check depends on none of those domains.
 */
export interface DomainChecks {
  /** Verifies the managed files of the repository at `root`. */
  readonly files?: (root: string) => void;
  /** Verifies the generated lists of the repository at `root`. */
  readonly buildConfig?: (root: string) => void;
  /** Verifies the Python rule lists of the repository at `root`. */
  readonly pythonRules?: (root: string) => void;
}

function known(value: string): string {
  if (!checkNames.includes(value))
    throw new InvalidArgumentError(`expected one of ${checkNames.join(", ")}`);
  return value;
}

export function checkCommand(domains: DomainChecks = {}): Command {
  return new Command("check")
    .description(
      `Run the checks factory.json lists; stop at the first failure.\n\nChecks: ${checkNames.join(", ")}`,
    )
    .argument(
      "[paths...]",
      "pathspecs that replace the check's default selection; needs --only",
    )
    .option("--only <check>", "run only this listed check", known)
    .action((paths: readonly string[], options: { readonly only?: string }) => {
      const repository = new GitRepository();
      run(
        {
          catalog: checkCatalog,
          repository,
          tool: new ProcessTool(repository.root, process.env),
          ...domains,
          log: console.log,
        },
        { only: options.only, paths },
      );
    });
}

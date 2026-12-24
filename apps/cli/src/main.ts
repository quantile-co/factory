// The factory command, `factory check` and `factory fix`, compiled with Bun
// into one binary that carries Commander and Shared's check tasks.
import { Command, InvalidArgumentError } from "commander";
import {
  CommandFailure,
  check,
  checkNames,
  fix,
  fixNames,
  type RepoOptions,
} from "#shared/features/check/server/run.ts";
import { version } from "../package.json" with { type: "json" };

function taskCommand(
  name: string,
  description: string,
  names: readonly string[],
  run: (options: RepoOptions) => void,
): Command {
  const oneOf = (value: string) => {
    if (!names.includes(value))
      throw new InvalidArgumentError(`expected one of ${names.join(", ")}`);
    return value;
  };
  return new Command(name)
    .description(`${description}\n\nTasks: ${names.join(", ")}`)
    .argument(
      "[paths...]",
      "pathspecs that replace the task's default selection; needs --only",
    )
    .option("--only <task>", "run only this task", oneOf)
    .option(
      "--skip <task>",
      "leave this task out (repeatable)",
      (value: string, previous: readonly string[]) => [
        ...previous,
        oneOf(value),
      ],
      [],
    )
    .action(
      (
        paths: readonly string[],
        options: { readonly only?: string; readonly skip: readonly string[] },
      ) => {
        run({ only: options.only, skip: options.skip, paths });
      },
    );
}

/** The factory command line: `factory check` and `factory fix`. */
export function program(): Command {
  return new Command("factory")
    .description(
      "Repository checks and fixes; each runs only when its config file exists.",
    )
    .version(version)
    .addCommand(
      taskCommand(
        "check",
        "Run the repository checks; stop at the first failure.",
        checkNames,
        check,
      ),
    )
    .addCommand(
      taskCommand(
        "fix",
        "Rewrite tracked files with the repository fixes.",
        fixNames,
        fix,
      ),
    );
}

if (import.meta.main) {
  try {
    await program().parseAsync(process.argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof CommandFailure ? error.exitCode : 1;
  }
}

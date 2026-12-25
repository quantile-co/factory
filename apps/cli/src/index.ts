// The factory command, `factory check`, compiled with Bun into one binary
// that carries Commander and Shared's check runner.
import { Command, InvalidArgumentError } from "commander";
import {
  CommandFailure,
  check,
  checkNames,
} from "#shared/features/check/server/checkRunner.ts";
import { version } from "../package.json" with { type: "json" };

/** The factory command line: `factory check`. */
export function program(): Command {
  const known = (value: string) => {
    if (!checkNames.includes(value))
      throw new InvalidArgumentError(
        `expected one of ${checkNames.join(", ")}`,
      );
    return value;
  };
  return new Command("factory")
    .description("Quantile Factory's repository commands.")
    .version(version)
    .addCommand(
      new Command("check")
        .description(
          `Run the checks factory.json lists; stop at the first failure.\n\nChecks: ${checkNames.join(", ")}`,
        )
        .argument(
          "[paths...]",
          "pathspecs that replace the check's default selection; needs --only",
        )
        .option("--only <check>", "run only this listed check", known)
        .action(
          (paths: readonly string[], options: { readonly only?: string }) => {
            check({ only: options.only, paths });
          },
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

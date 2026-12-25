// The factory command, `factory check` and `factory files`, compiled with
// Bun into one binary that carries Commander and Shared's features.
import { execFileSync } from "node:child_process";
import { Command, InvalidArgumentError } from "commander";
import {
  CommandFailure,
  check,
  checkNames,
} from "#shared/features/check/server/checkRunner.ts";
import {
  checkFiles,
  readManifest,
  writeFiles,
} from "#shared/features/files/server/fileRunner.ts";
import { version } from "../package.json" with { type: "json" };

/**
 * The managed-file manifest Factory's Nix dev shell exports; outside it a
 * repository has no managed files.
 */
const manifestVariable = "QUANTILE_FACTORY_FILES";

function root(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
}

/** The factory command line: `factory check` and `factory files`. */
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
            const manifest = process.env[manifestVariable];
            check({
              only: options.only,
              paths,
              files:
                manifest === undefined || manifest === ""
                  ? undefined
                  : (repository) =>
                      checkFiles(repository, readManifest(manifest)),
            });
          },
        ),
    )
    .addCommand(
      new Command("files")
        .description(
          "Copy or seed the managed files a manifest lists, or check them.",
        )
        .argument("<action>", "write or check", (value: string) => {
          if (value !== "write" && value !== "check")
            throw new InvalidArgumentError("expected write or check");
          return value;
        })
        .requiredOption(
          "--manifest <path>",
          `the manifest Nix wrote; defaults to $${manifestVariable}`,
          process.env[manifestVariable],
        )
        .action((action: string, options: { readonly manifest: string }) => {
          const manifest = readManifest(options.manifest);
          if (action === "write") writeFiles(process.cwd(), manifest);
          else checkFiles(root(), manifest);
        }),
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

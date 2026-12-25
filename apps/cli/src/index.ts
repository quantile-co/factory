// The factory command, `factory check`, `factory files` and `factory amp`,
// compiled with Bun into one binary that carries Commander and Shared's
// features.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  readNixcacheConfig,
  runNixcache,
  startNixcache,
} from "@quantile-co/factory-shared/features/amp/server/nixcache";
import {
  CommandFailure,
  check,
  checkNames,
} from "@quantile-co/factory-shared/features/check/server/checkRunner";
import {
  checkFiles,
  readManifest,
  writeFiles,
} from "@quantile-co/factory-shared/features/files/server/fileRunner";
import { Command, InvalidArgumentError } from "commander";
import { version } from "../package.json" with { type: "json" };

/**
 * The managed-file manifest Factory's Nix dev shell exports; outside it a
 * repository has no managed files.
 */
const manifestVariable = "QUANTILE_FACTORY_FILES";

/** The Namespace cache reader config Factory's Nix dev shell exports. */
const nixcacheVariable = "QUANTILE_FACTORY_AMP_NIXCACHE";

// A shell command that runs this same factory command, compiled or not.
function self(args: readonly string[]): string {
  const compiled = process.argv[1]?.startsWith("/$bunfs/") ?? false;
  const words = compiled
    ? [process.execPath, ...args]
    : [process.execPath, ...process.execArgv, process.argv[1] ?? "", ...args];
  return words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
}

function root(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
}

/** The factory command line: `factory check`, `factory files` and `factory amp`. */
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
    )
    .addCommand(
      new Command("amp").description("Commands for Amp orbs.").addCommand(
        new Command("nixcache")
          .description(
            "Start the orb's read-only Namespace cache reader, or run it as the orb service.",
          )
          .argument("<action>", "start or run", (value: string) => {
            if (value !== "start" && value !== "run")
              throw new InvalidArgumentError("expected start or run");
            return value;
          })
          .requiredOption(
            "--config <path>",
            `the reader config Nix wrote; defaults to $${nixcacheVariable}`,
            process.env[nixcacheVariable],
          )
          .action(
            async (action: string, options: { readonly config: string }) => {
              // The reader runs only in an Amp orb, which grants its identity.
              if (process.env.AMP_ORB !== "1") return;
              // XDG base directories, where an empty value means unset.
              const base = (variable: string, fallback: string) => {
                const value = process.env[variable];
                return value === undefined || value === ""
                  ? join(process.env.HOME ?? "", fallback)
                  : value;
              };
              const reader = readNixcacheConfig(options.config, {
                configHome: base("XDG_CONFIG_HOME", ".config"),
                cacheHome: base("XDG_CACHE_HOME", ".cache"),
              });
              if (action === "start")
                startNixcache(
                  reader,
                  `exec ${self(["amp", "nixcache", "run", "--config", options.config])}`,
                );
              else process.exitCode = await runNixcache(reader);
            },
          ),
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

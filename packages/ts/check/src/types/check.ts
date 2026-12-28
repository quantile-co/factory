// A repository check: one named tool run that passes or fails. A repository
// picks its checks in factory.json; `factory check` runs the listed ones in
// the catalog's order.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { factoryConfigFile, factoryConfigKeys } from "./protected-files.ts";

/** A check, run with what `Context` gives it. */
export interface Check<Context> {
  readonly name: string;
  /** Default pathspecs; a check without them takes no paths. */
  readonly paths?: readonly string[];
  /** Throws a CommandFailure when the check fails. */
  readonly run: (context: Context) => void;
}

/** Which listed checks to run, and on what. */
export interface Selection {
  /** Run only this listed check. */
  readonly only?: string;
  /** Pathspecs that replace the check's default selection; needs `only`. */
  readonly paths?: readonly string[];
}

/** A check's tool is not on PATH. */
export class ToolNotInstalled extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`${command} is not installed`);
    this.name = "ToolNotInstalled";
    this.command = command;
  }
}

/** Fail with every problem listed, or pass when there are none. */
export function failWith(title: string, problems: readonly string[]): void {
  if (problems.length > 0)
    throw new CommandFailure(1, `${title}:\n${problems.join("\n")}`);
}

/** Run `check` on each file, reporting every file before failing. */
export function forEachFile(
  files: readonly string[],
  check: (file: string) => void,
): void {
  let failure: unknown;
  for (const file of files)
    try {
      check(file);
    } catch (error) {
      if (!(error instanceof CommandFailure)) throw error;
      failure = error;
    }
  if (failure !== undefined) throw failure;
}

/**
 * The checks a factory.json lists, of the `names` the catalog knows. The
 * file is required: without it the repository has not chosen any checks.
 */
export function listedChecks(
  text: string | undefined,
  names: readonly string[],
): ReadonlySet<string> {
  if (text === undefined)
    throw new AppError(
      "invalid",
      `factory check needs ${factoryConfigFile} in the repository root, with a "check" list of checks to run`,
    );
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new AppError(
      "invalid",
      `${factoryConfigFile} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (typeof config !== "object" || config === null || Array.isArray(config))
    throw new AppError("invalid", `${factoryConfigFile} must be a JSON object`);
  const keys = Object.keys(config).filter(
    (key) => !factoryConfigKeys.includes(key),
  );
  if (keys.length > 0)
    throw new AppError(
      "invalid",
      `${factoryConfigFile} has unknown keys ${keys.join(", ")}; expected ${factoryConfigKeys.join(", ")}`,
    );
  const listed: unknown = "check" in config ? config.check : undefined;
  if (
    !Array.isArray(listed) ||
    !listed.every((name) => typeof name === "string")
  )
    throw new AppError(
      "invalid",
      `${factoryConfigFile} needs a "check" list of check names`,
    );
  const unknown = listed.filter((name) => !names.includes(name));
  if (unknown.length > 0)
    throw new AppError(
      "invalid",
      `${factoryConfigFile} lists unknown checks ${unknown.join(", ")}; expected some of ${names.join(", ")}`,
    );
  return new Set(listed);
}

// Pathspecs several checks select the same files with.

export const nixFiles: readonly string[] = ["*.nix"];
export const generatedFiles: readonly string[] = [
  ":(exclude,glob)**/build/**",
  ":(exclude,glob)**/vendor/**",
  ":(exclude,glob)**/third_party/**",
];
export const goFiles: readonly string[] = [
  "*.go",
  ":(exclude)*.pb.go",
  ":(exclude)*.gen.go",
  ":(exclude)*_templ.go",
  ":(exclude,glob)**/vendor/**",
];
export const pythonFiles: readonly string[] = ["*.py", "*.pyi"];

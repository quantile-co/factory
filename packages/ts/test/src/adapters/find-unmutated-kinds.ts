// Which kinds of mutation run have nothing to change, from the `mutate` list
// in each kind's Stryker config file. Stryker fails a run that has no test,
// and a kind with no code of its own has none: `factory test` does not start
// that run.
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type CodeKind, codeKinds } from "../types/selection.ts";

const configFile = (kind: CodeKind): string =>
  kind === "unit" ? "stryker.config.json" : `stryker.${kind}.config.json`;

/** The `mutate` list of a Stryker config file that has one. */
function mutatePatterns(file: string): readonly string[] | undefined {
  if (!existsSync(file)) return undefined;
  const config: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof config !== "object" || config === null || !("mutate" in config))
    return undefined;
  const { mutate } = config;
  return Array.isArray(mutate) &&
    mutate.every((pattern) => typeof pattern === "string")
    ? mutate
    : undefined;
}

// A pattern may end in the lines to change: src/add.ts:4-9 or :4:2-9:7.
const lines = /:\d+(?::\d+)?-\d+(?::\d+)?$/u;

/** Whether no file matches the patterns; `!` starts one that leaves out. */
function matchNothing(root: string, patterns: readonly string[]): boolean {
  const named = patterns.map((pattern) => pattern.replace(lines, ""));
  const leftOut = named.filter((pattern) => pattern.startsWith("!"));
  return (
    globSync(
      named.filter((pattern) => !pattern.startsWith("!")),
      { cwd: root, exclude: leftOut.map((pattern) => pattern.slice(1)) },
    ).length === 0
  );
}

/**
 * The kinds whose config file names no file that exists. A kind without a
 * config file, or without a `mutate` list in it, is not one of them:
 * Stryker says what is wrong with those itself. `root` is the root of the
 * repository.
 */
export function findUnmutatedKinds(root: string): readonly CodeKind[] {
  return codeKinds.filter((kind) => {
    const patterns = mutatePatterns(join(root, configFile(kind)));
    return patterns !== undefined && matchNothing(root, patterns);
  });
}

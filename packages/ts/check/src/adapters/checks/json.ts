import type { RepositoryCheck } from "../../services/run.ts";
// JSON: every JSON file parses and repeats no object key.
import { failWith } from "../../types/check.ts";

interface OpenObject {
  readonly keys: Set<string>;
  key: boolean;
}

/**
 * Why a JSON document is invalid: a parse error, or each object key that
 * repeats, which JSON.parse accepts by keeping the last value.
 */
function jsonProblems(source: string): string[] {
  try {
    JSON.parse(source);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  return duplicateKeys(source);
}

// The document is valid, so its strings and brackets are enough to track
// which strings are keys; numbers and literals never hold either.
function duplicateKeys(source: string): string[] {
  const problems: string[] = [];
  const objects: (OpenObject | undefined)[] = [];
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/gu)) {
    const current = objects.at(-1);
    if (token === "{") objects.push({ keys: new Set(), key: true });
    else if (token === "[") objects.push(undefined);
    else if (token === "}" || token === "]") objects.pop();
    else if (current !== undefined && token === ":") current.key = false;
    else if (current !== undefined && token === ",") current.key = true;
    else if (current?.key === true) {
      const key: unknown = JSON.parse(token);
      if (typeof key !== "string") continue;
      if (current.keys.has(key)) problems.push(`duplicate key ${token}`);
      current.keys.add(key);
    }
  }
  return problems;
}

export const json: RepositoryCheck = {
  name: "json",
  // tsconfig files allow comments, so they are not strict JSON.
  paths: ["*.json", ":(exclude,glob)**/*tsconfig*.json"],
  run: ({ repository, paths }) => {
    failWith(
      "Invalid JSON",
      repository
        .files(paths, true)
        .flatMap((file) =>
          jsonProblems(repository.read(file) ?? "").map(
            (problem) => `${file}: ${problem}`,
          ),
        ),
    );
  },
};

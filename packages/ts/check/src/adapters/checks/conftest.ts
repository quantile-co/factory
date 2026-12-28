// Conftest: the inputs a hook names pass the repository's policies.
// conftest.toml names the policy directory and namespace; the hook's
// pathspecs pick the inputs, since no default fits every policy.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";

function length(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** How many policy rules Conftest's JSON report says it evaluated. */
function evaluatedRules(report: string): number {
  const results: unknown = JSON.parse(report);
  if (!Array.isArray(results)) return 0;
  const entries: readonly unknown[] = results;
  let total = 0;
  for (const result of entries) {
    if (typeof result !== "object" || result === null) continue;
    if ("successes" in result && typeof result.successes === "number")
      total += result.successes;
    if ("failures" in result) total += length(result.failures);
    if ("warnings" in result) total += length(result.warnings);
    if ("exceptions" in result) total += length(result.exceptions);
  }
  return total;
}

export const conftest: RepositoryCheck = {
  name: "conftest",
  paths: [],
  run: ({ repository, tool, paths }) => {
    const files = paths.length > 0 ? repository.files(paths, true) : [];
    if (files.length === 0) return;
    const report = tool.read("conftest", [
      "test",
      "--output",
      "json",
      "--",
      ...files,
    ]);
    // A wrong namespace evaluates no rule and passes; refuse that.
    if (evaluatedRules(report) === 0)
      throw new CommandFailure(1, "Conftest evaluated no policy rule");
  },
};

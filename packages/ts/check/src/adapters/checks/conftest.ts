// Conftest: the inputs a hook names pass the repository's policies.
// conftest.toml names the policy directory and namespace; the hook's
// pathspecs pick the inputs, since no default fits every policy.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

function length(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** How many rules one input's result names, passed or not. */
function ruleCount(result: unknown): number {
  if (!isRecord(result)) return 0;
  const { successes, failures, warnings, exceptions } = result;
  return (
    (typeof successes === "number" ? successes : 0) +
    length(failures) +
    length(warnings) +
    length(exceptions)
  );
}

/** How many policy rules Conftest's JSON report says it evaluated. */
function evaluatedRules(report: string): number {
  const results: unknown = JSON.parse(report);
  if (!Array.isArray(results)) return 0;
  const entries: readonly unknown[] = results;
  let total = 0;
  for (const result of entries) total += ruleCount(result);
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

// Semgrep rule tests: every rule under .semgrep has a test, and each passes.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { semgrepEnvironment } from "../process-tool.ts";

/**
 * Whether each rule test in Semgrep's `--test --json` report passed; nothing
 * when the report has another shape.
 */
function testOutcomes(report: string): boolean[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(report);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || !("results" in parsed))
    return undefined;
  const { results } = parsed;
  if (typeof results !== "object" || results === null) return undefined;
  const outcomes: boolean[] = [];
  const files: readonly unknown[] = Object.values(results);
  for (const file of files) {
    if (typeof file !== "object" || file === null || !("checks" in file))
      return undefined;
    const { checks } = file;
    if (typeof checks !== "object" || checks === null) return undefined;
    const rules: readonly unknown[] = Object.values(checks);
    for (const rule of rules) {
      if (typeof rule !== "object" || rule === null || !("passed" in rule))
        return undefined;
      outcomes.push(rule.passed === true);
    }
  }
  return outcomes;
}

export const semgrepTests: RepositoryCheck = {
  name: "semgrep-tests",
  run: ({ tool, log }) => {
    const { status, stdout } = tool.capture(
      "semgrep",
      [
        "--test",
        ".semgrep/tests",
        "--config",
        ".semgrep",
        "--metrics",
        "off",
        "--json",
      ],
      { env: semgrepEnvironment },
    );
    const outcomes = testOutcomes(stdout);
    if (outcomes === undefined) log(stdout);
    if (status !== 0 || outcomes?.every(Boolean) !== true)
      throw new CommandFailure(
        status === 0 ? 1 : status,
        "Semgrep rule tests failed",
      );
    if (outcomes.length === 0)
      throw new CommandFailure(1, "No Semgrep rule tests selected");
    log(`Semgrep rule tests passed (${outcomes.length}).`);
  },
};

// Semgrep rule tests: every rule under .semgrep has a test, and each passes.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { semgrepEnvironment } from "../tool-environment.ts";

/** The values of the object `value` holds under `key`, if it holds one. */
function members(value: unknown, key: string): readonly unknown[] | undefined {
  if (typeof value !== "object" || value === null || !(key in value))
    return undefined;
  const member: unknown = Reflect.get(value, key);
  return typeof member === "object" && member !== null
    ? Object.values(member)
    : undefined;
}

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
  const files = members(parsed, "results");
  if (files === undefined) return undefined;
  const outcomes: boolean[] = [];
  for (const file of files) {
    const rules = members(file, "checks");
    if (rules === undefined) return undefined;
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

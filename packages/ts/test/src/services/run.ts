// `factory test`: run the selected kinds of test in order and stop at the
// first that fails.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import {
  type PythonTests,
  type Selection,
  type Step,
  steps,
} from "../types/selection.ts";

export interface RunDeps {
  /** Runs one step in the repository; throws when it fails. */
  readonly execute: (step: Step) => void;
  /** The repository's Python; a repository without Python has none. */
  readonly python?: PythonTests;
  /**
   * The Python mutation score over every package, as a percentage, from what
   * mutmut exported; undefined when it exported nothing.
   */
  readonly pythonMutationScore: () => number | undefined;
  readonly log: (message: string) => void;
}

function holdMutationGate(deps: RunDeps, gate: number): void {
  const score = deps.pythonMutationScore();
  if (score === undefined)
    throw new AppError("failed", "mutmut exported no results to score");
  deps.log(
    `factory test: Python mutation score ${score}%; it may not fall below ${gate}%`,
  );
  if (score < gate)
    throw new AppError(
      "failed",
      `Python mutation score ${score}% is below ${gate}%`,
    );
}

export function run(deps: RunDeps, selection: Selection): void {
  for (const step of steps(selection, deps.python)) {
    deps.log(
      `factory test: ${step.kind} (${[step.command, ...step.args].join(" ")}${step.directory === undefined ? "" : ` in ${step.directory}`})${step.sandboxed ? " in a sandbox" : ""}`,
    );
    deps.execute(step);
    if (step.mutationGate !== undefined)
      holdMutationGate(deps, step.mutationGate);
  }
}

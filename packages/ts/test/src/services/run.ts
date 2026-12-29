// `factory test`: run the selected kinds of test in order and stop at the
// first that fails.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import {
  type Repository,
  type Selection,
  type Step,
  steps,
} from "../types/selection.ts";

export interface RunDeps extends Repository {
  /** Runs one step in the repository; throws when it fails. */
  readonly execute: (step: Step) => void;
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

const described = ({ command, args, directory }: Step): string =>
  `${[command, ...args].join(" ")}${directory === undefined ? "" : ` in ${directory}`}`;

/**
 * Runs the step. A tool that fails only because it found no test of the kind
 * has not failed: a repository does not have every kind from its first day.
 */
function execute(deps: RunDeps, step: Step): void {
  try {
    deps.execute(step);
  } catch (error) {
    const foundNoTests =
      error instanceof CommandFailure && error.exitCode === step.noTestsExit;
    if (!foundNoTests) throw error;
    deps.log(`factory test: ${step.kind}: found no tests, which passes`);
  }
}

export function run(deps: RunDeps, selection: Selection): void {
  for (const step of steps(selection, deps)) {
    if (step.skipped === undefined) {
      deps.log(
        `factory test: ${step.kind} (${described(step)})${step.sandboxed ? " in a sandbox" : ""}`,
      );
      execute(deps, step);
      if (step.mutationGate !== undefined)
        holdMutationGate(deps, step.mutationGate);
    } else {
      deps.log(
        `factory test: ${step.kind} (${described(step)}) skipped: ${step.skipped}`,
      );
    }
  }
}

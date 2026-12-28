// `factory test`: run the selected kinds of test in order and stop at the
// first that fails.
import { type Selection, type Step, steps } from "../types/selection.ts";

export interface RunDeps {
  /** Runs one step in the repository; throws when it fails. */
  readonly execute: (step: Step) => void;
  readonly log: (message: string) => void;
}

export function run(deps: RunDeps, selection: Selection): void {
  for (const step of steps(selection)) {
    deps.log(
      `factory test: ${step.kind} (${[step.command, ...step.args].join(" ")})${step.sandboxed ? " in a sandbox" : ""}`,
    );
    deps.execute(step);
  }
}

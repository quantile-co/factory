import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { expect, it } from "vitest";
import type { PythonTests, Step } from "../types/selection.ts";
import { run } from "./run.ts";

function setup(failing?: string, score?: number, exitCode = 3) {
  const ran: string[] = [];
  const logged: string[] = [];
  return {
    ran,
    logged,
    deps: {
      execute: (step: Step) => {
        ran.push(step.kind);
        if (step.kind === failing)
          throw new CommandFailure(exitCode, `${step.command} failed`);
      },
      pythonMutationScore: () => score,
      log: (message: string) => logged.push(message),
    },
  };
}

const python: PythonTests = {
  gates: {
    allCoverage: 70,
    integrationCoverage: 40,
    systemCoverage: 70,
    unitMutation: 80,
  },
  mutated: ["packages/py/shop"],
  measured: ["unit", "integration", "system", "all"],
};

it("runs each kind in order and says what it runs", () => {
  const { ran, logged, deps } = setup();
  run(deps, { mode: "run" });
  expect(ran).toEqual(["unit", "integration", "system"]);
  expect(logged[1]).toBe(
    "factory test: integration (vitest run --config vitest.integration.config.ts --passWithNoTests)",
  );
});

it("stops at the first kind that fails, with its failure", () => {
  const { ran, deps } = setup("integration");
  expect(() => {
    run(deps, { mode: "coverage" });
  }).toThrow(new CommandFailure(3, "vitest failed"));
  expect(ran).toEqual(["unit", "integration"]);
});

it("says which runs happen in a sandbox", () => {
  const { logged, deps } = setup();
  run(deps, { kind: "system", mode: "mutation" });
  expect(logged).toEqual([
    "factory test: system (stryker run stryker.system.config.json) in a sandbox",
  ]);
});

it("runs a repository's Python tests after its TypeScript ones, and says where", () => {
  const { logged, deps } = setup();
  run({ ...deps, python }, { kind: "integration", mode: "run" });
  expect(logged).toEqual([
    "factory test: integration (vitest run --config vitest.integration.config.ts --passWithNoTests)",
    "factory test: integration (pytest --junitxml=out/test/integration/results/pytest.xml -m integration)",
  ]);
});

it("goes on when pytest found no test of a kind, and says so", () => {
  // pytest exits with 5 when nothing has the kind's marker.
  const none = setup("integration", undefined, 5);
  // Vitest runs first and fails with the same code: that is a failure.
  expect(() => {
    run(none.deps, { mode: "run" });
  }).toThrow(new CommandFailure(5, "vitest failed"));
  const pytestOnly = setup();
  const execute = (step: Step) => {
    pytestOnly.ran.push(`${step.kind} ${step.command}`);
    if (step.command === "pytest" && step.kind !== "unit")
      throw new CommandFailure(5, "pytest failed");
  };
  run({ ...pytestOnly.deps, execute, python }, { mode: "run" });
  expect(pytestOnly.ran).toEqual([
    "unit vitest",
    "unit pytest",
    "integration vitest",
    "integration pytest",
    "system vitest",
    "system pytest",
  ]);
  expect(pytestOnly.logged.filter((line) => line.includes("no tests"))).toEqual(
    [
      "factory test: integration: found no tests, which passes",
      "factory test: system: found no tests, which passes",
    ],
  );
  // Any other failure of pytest stops the run.
  const failing = setup();
  expect(() => {
    run(
      {
        ...failing.deps,
        execute: (step) => {
          if (step.command === "pytest")
            throw new CommandFailure(1, "pytest failed");
        },
        python,
      },
      { kind: "unit", mode: "run" },
    );
  }).toThrow(new CommandFailure(1, "pytest failed"));
});

it("does not start a mutation run that has no file to change, and says why", () => {
  const { ran, logged, deps } = setup();
  run({ ...deps, nothingToMutate: ["integration"] }, { mode: "mutation" });
  expect(ran).toEqual(["unit", "system", "all"]);
  expect(logged[1]).toBe(
    "factory test: integration (stryker run stryker.integration.config.json) skipped: its config file names no file to change",
  );
});

it("holds the Python mutation score to its gate once mutmut has run in every package", () => {
  const passing = setup(undefined, 80);
  run({ ...passing.deps, python }, { kind: "unit", mode: "mutation" });
  expect(passing.logged).toEqual([
    "factory test: unit (stryker run)",
    "factory test: unit (mutmut run in packages/py/shop)",
    "factory test: unit (mutmut export-cicd-stats in packages/py/shop)",
    "factory test: Python mutation score 80%; it may not fall below 80%",
  ]);
  const below = setup(undefined, 79.9);
  expect(() => {
    run({ ...below.deps, python }, { kind: "unit", mode: "mutation" });
  }).toThrow("Python mutation score 79.9% is below 80%");
  // A gate with nothing to score is not a pass.
  const nothing = setup();
  expect(() => {
    run({ ...nothing.deps, python }, { kind: "unit", mode: "mutation" });
  }).toThrow("mutmut exported no results to score");
});

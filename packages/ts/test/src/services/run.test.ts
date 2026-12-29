import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { expect, it } from "vitest";
import type { PythonTests, Step } from "../types/selection.ts";
import { run } from "./run.ts";

function setup(failing?: string, score?: number) {
  const ran: string[] = [];
  const logged: string[] = [];
  return {
    ran,
    logged,
    deps: {
      execute: (step: Step) => {
        ran.push(step.kind);
        if (step.kind === failing) throw new CommandFailure(3, "vitest failed");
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
};

it("runs each kind in order and says what it runs", () => {
  const { ran, logged, deps } = setup();
  run(deps, { mode: "run" });
  expect(ran).toEqual(["unit", "integration", "system"]);
  expect(logged[1]).toBe(
    "factory test: integration (vitest run --config vitest.integration.config.ts)",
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
    "factory test: integration (vitest run --config vitest.integration.config.ts)",
    "factory test: integration (pytest --junitxml=out/test/integration/results/pytest.xml -m integration)",
  ]);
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

import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { expect, it } from "vitest";
import type { Step } from "../types/selection.ts";
import { run } from "./run.ts";

function setup(failing?: string) {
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
      log: (message: string) => logged.push(message),
    },
  };
}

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

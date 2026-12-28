import { expect, it } from "vitest";
import { parseKind, steps } from "./selection.ts";

const commands = (selection: Parameters<typeof steps>[0]): string[] =>
  steps(selection).map(({ command, args }) => [command, ...args].join(" "));

it("runs the unit, integration and system tests in that order, each with its own config", () => {
  expect(commands({ mode: "run" })).toEqual([
    "vitest run",
    "vitest run --config vitest.integration.config.ts",
    "vitest run --config vitest.system.config.ts",
  ]);
});

it("adds every test in one run when it measures coverage or mutation", () => {
  expect(commands({ mode: "coverage" })).toEqual([
    "vitest run --coverage",
    "vitest run --config vitest.integration.config.ts --coverage",
    "vitest run --config vitest.system.config.ts --coverage",
    "vitest run --config vitest.all.config.ts --coverage",
  ]);
  expect(commands({ mode: "mutation" })).toEqual([
    "stryker run",
    "stryker run stryker.integration.config.json",
    "stryker run stryker.system.config.json",
    "stryker run stryker.all.config.json",
  ]);
});

it("runs one kind when it is named", () => {
  expect(commands({ kind: "system", mode: "coverage" })).toEqual([
    "vitest run --config vitest.system.config.ts --coverage",
  ]);
  expect(commands({ kind: "unit", mode: "run" })).toEqual(["vitest run"]);
});

it("refuses all without a measurement", () => {
  expect(() => steps({ kind: "all", mode: "run" })).toThrow(
    "it needs --coverage or --mutation",
  );
});

it("sandboxes every mutation run but the unit tests', and no other run", () => {
  expect(
    steps({ mode: "mutation" }).map(({ kind, sandboxed }) => [kind, sandboxed]),
  ).toEqual([
    ["unit", false],
    ["integration", true],
    ["system", true],
    ["all", true],
  ]);
  expect(steps({ mode: "coverage" }).some(({ sandboxed }) => sandboxed)).toBe(
    false,
  );
});

it("fixes Hegel's inputs for mutation runs only", () => {
  expect(steps({ kind: "unit", mode: "mutation" })[0]?.env).toEqual({
    HEGEL_DEFAULT_PROFILE: "ci",
  });
  expect(steps({ kind: "unit", mode: "coverage" })[0]?.env).toEqual({});
});

it("names the kinds it knows when it is given another", () => {
  expect(parseKind("system")).toBe("system");
  expect(() => parseKind("e2e")).toThrow(
    "expected one of unit, integration, system, all",
  );
});

import { expect, it } from "vitest";
import {
  mergeRows,
  nameAfter,
  readPythonCoverage,
  readPythonMutation,
  readTypescriptCoverage,
  readTypescriptMutation,
  totalPythonMutationScore,
} from "./read-test-numbers.ts";

it("reads Vitest's coverage with paths from the root, and leaves the total out", () => {
  const counted = (covered: number, total: number) => ({ total, covered });
  const summary = {
    total: { lines: counted(3, 4), branches: counted(1, 2) },
    "/repo/packages/ts/traces/src/services/a.ts": {
      lines: counted(3, 4),
      branches: counted(1, 2),
    },
    "/repo/packages/ts/traces/src/types/b.ts": {
      lines: counted(0, 0),
      branches: counted(0, 0),
    },
  };

  expect(readTypescriptCoverage(summary, "/repo/")).toEqual([
    {
      path: "packages/ts/traces/src/services/a.ts",
      line_coverage: 75,
      branch_coverage: 50,
    },
    {
      path: "packages/ts/traces/src/types/b.ts",
      line_coverage: 100,
      branch_coverage: 100,
    },
  ]);
});

it("reads coverage.py's coverage", () => {
  const summary = {
    covered_lines: 9,
    num_statements: 12,
    covered_branches: 1,
    num_branches: 3,
  };

  expect(
    readPythonCoverage({
      files: { "packages/py/x/src/factory_x/services/a.py": { summary } },
    }),
  ).toEqual([
    {
      path: "packages/py/x/src/factory_x/services/a.py",
      line_coverage: 75,
      branch_coverage: 33.3,
    },
  ]);
});

it("counts a change with no test as missed, and one that would not run as nothing", () => {
  const statuses = [
    "Killed",
    "Killed",
    "Timeout",
    "Survived",
    "NoCoverage",
    "RuntimeError",
    "CompileError",
  ];
  const report = {
    files: {
      "packages/ts/x/src/services/a.ts": {
        mutants: statuses.map((status) => ({ status })),
      },
    },
  };

  expect(readTypescriptMutation(report)).toEqual([
    {
      path: "packages/ts/x/src/services/a.ts",
      mutation_score: 60,
      mutants_survived: 2,
    },
  ]);
});

it("reads mutmut's exit codes the same way", () => {
  const meta = {
    exit_code_by_key: { a: 1, b: 3, c: 0, d: 33, e: null, f: 34 },
  };

  expect(
    readPythonMutation("packages/py/x/src/factory_x/services/a.py", meta),
  ).toEqual({
    path: "packages/py/x/src/factory_x/services/a.py",
    mutation_score: 50,
    mutants_survived: 2,
  });
});

it("names the columns after the kind of test, and puts the numbers of one file on one row", () => {
  const unit = nameAfter("unit", [
    { path: "b.ts", line_coverage: 80, mutation_score: 60 },
    { path: "a.ts", line_coverage: 10 },
  ]);
  const integration = nameAfter("integration", [
    { path: "b.ts", line_coverage: 5 },
  ]);

  expect(mergeRows(unit, integration)).toEqual([
    { path: "a.ts", unit_line_coverage: 10 },
    {
      path: "b.ts",
      unit_line_coverage: 80,
      unit_mutation_score: 60,
      integration_line_coverage: 5,
    },
  ]);
});

it("adds the packages up for the Python mutation score", () => {
  const anomalies = { killed: 21, timeout: 0, survived: 4, no_tests: 0 };
  const staticAnalysis = { killed: 176, timeout: 1, survived: 20, no_tests: 4 };

  expect(totalPythonMutationScore([anomalies, staticAnalysis])).toBe(87.6);
});

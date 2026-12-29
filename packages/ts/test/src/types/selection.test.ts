import { expect, it } from "vitest";
import {
  parseE2eTool,
  parseKind,
  type PythonTests,
  steps,
} from "./selection.ts";

const commands = (selection: Parameters<typeof steps>[0]): string[] =>
  steps(selection).map(({ command, args }) => [command, ...args].join(" "));

it("runs the unit, integration and system tests in that order, each with its own config", () => {
  expect(commands({ mode: "run" })).toEqual([
    "vitest run --passWithNoTests",
    "vitest run --config vitest.integration.config.ts --passWithNoTests",
    "vitest run --config vitest.system.config.ts --passWithNoTests",
  ]);
});

it("adds every test in one run when it measures coverage or mutation", () => {
  expect(commands({ mode: "coverage" })).toEqual([
    "vitest run --coverage --passWithNoTests",
    "vitest run --config vitest.integration.config.ts --coverage --passWithNoTests",
    "vitest run --config vitest.system.config.ts --coverage --passWithNoTests",
    "vitest run --config vitest.all.config.ts --coverage --passWithNoTests",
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
    "vitest run --config vitest.system.config.ts --coverage --passWithNoTests",
  ]);
  expect(commands({ kind: "unit", mode: "run" })).toEqual([
    "vitest run --passWithNoTests",
  ]);
});

it("skips the mutation run of a kind that has no file to change, and no other", () => {
  const runs = steps(
    { mode: "mutation" },
    { nothingToMutate: ["system", "integration"] },
  );
  expect(runs.map(({ kind, skipped }) => [kind, skipped])).toEqual([
    ["unit", undefined],
    ["integration", "its config file names no file to change"],
    ["system", "its config file names no file to change"],
    ["all", undefined],
  ]);
  // Vitest decides for itself: its coverage gate fails untested code.
  expect(
    steps({ mode: "coverage" }, { nothingToMutate: ["system"] }).some(
      ({ skipped }) => skipped !== undefined,
    ),
  ).toBe(false);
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
  expect(parseKind("e2e")).toBe("e2e");
  expect(() => parseKind("smoke")).toThrow(
    "expected one of unit, integration, system, all, e2e",
  );
});

const python: PythonTests = {
  gates: {
    allCoverage: 71,
    integrationCoverage: 41,
    systemCoverage: 72,
    unitMutation: 81,
  },
  mutated: ["packages/py/shop", "packages/py/stock"],
  measured: ["unit", "integration", "system", "all"],
};

/** The Python runs of a selection, each with the folder it runs in. */
const pythonRuns = (selection: Parameters<typeof steps>[0]): string[] =>
  steps(selection, { python })
    .filter(({ from }) => from === "python")
    .map(({ command, args, directory }) =>
      [...(directory === undefined ? [] : [directory]), command, ...args].join(
        " ",
      ),
    );

it("runs no Python in a repository without it", () => {
  expect(steps({ mode: "coverage" }).map(({ from }) => from)).toEqual([
    "node",
    "node",
    "node",
    "node",
  ]);
});

it("runs pytest after Vitest for each kind, by the marker of the kind's folder", () => {
  expect(
    steps({ mode: "run" }, { python }).map(({ kind, command }) => [
      kind,
      command,
    ]),
  ).toEqual([
    ["unit", "vitest"],
    ["unit", "pytest"],
    ["integration", "vitest"],
    ["integration", "pytest"],
    ["system", "vitest"],
    ["system", "pytest"],
  ]);
  expect(pythonRuns({ mode: "run" })).toEqual([
    // pyproject.toml's own options are the unit tests'.
    "pytest",
    "pytest --junitxml=out/test/integration/results/pytest.xml -m integration",
    "pytest --junitxml=out/test/system/results/pytest.xml -m system",
  ]);
});

it("measures Python coverage of the folders a kind is for, against the repository's gate", () => {
  expect(pythonRuns({ kind: "integration", mode: "coverage" })).toEqual([
    "coverage run -m pytest --junitxml=out/test/integration/results/pytest.xml -m integration",
    "coverage html --include=*/adapters/*,*/_adapters/* --fail-under=0 -d out/test/integration/coverage/python",
    "coverage json --include=*/adapters/*,*/_adapters/* --fail-under=0 -o out/test/integration/coverage/python/coverage.json",
    "coverage report --include=*/adapters/*,*/_adapters/* --fail-under=41",
  ]);
  expect(pythonRuns({ kind: "system", mode: "coverage" }).at(-1)).toBe(
    "coverage report --include=*/jobs/*,*/cli/* --fail-under=72",
  );
  // The unit gate is coverage.py's own fail_under.
  expect(pythonRuns({ kind: "unit", mode: "coverage" })).toEqual([
    "coverage run -m pytest",
    "coverage html --include=*/services/*,*/types/*,*/utils/* --fail-under=0 -d out/test/unit/coverage/python",
    "coverage json --include=*/services/*,*/types/*,*/utils/* --fail-under=0 -o out/test/unit/coverage/python/coverage.json",
    "coverage report --include=*/services/*,*/types/*,*/utils/*",
  ]);
  // Everything, by every test, the E2E ones too.
  expect(pythonRuns({ kind: "all", mode: "coverage" })).toEqual([
    "coverage run -m pytest --junitxml=out/test/all/results/pytest.xml -m e2e or not e2e",
    "coverage html --fail-under=0 -d out/test/all/coverage/python",
    "coverage json --fail-under=0 -o out/test/all/coverage/python/coverage.json",
    "coverage report --fail-under=71",
  ]);
  // Each kind keeps its own data file.
  expect(
    steps({ kind: "system", mode: "coverage" }, { python }).at(-1)?.env,
  ).toEqual({ COVERAGE_FILE: "out/test/system/coverage/python/.coverage" });
});

it("reports no Python coverage for a kind that has no Python code of its own", () => {
  const withoutEntryPoints = {
    python: { ...python, measured: ["unit", "integration", "all"] as const },
  };
  expect(
    steps({ kind: "system", mode: "coverage" }, withoutEntryPoints)
      .filter(({ from }) => from === "python")
      .map(({ command, args }) => [command, ...args].join(" ")),
  ).toEqual([
    "coverage run -m pytest --junitxml=out/test/system/results/pytest.xml -m system",
  ]);
  // A kind that has code keeps its gate, whether or not it has a test.
  expect(
    steps({ kind: "integration", mode: "coverage" }, withoutEntryPoints).at(-1)
      ?.args,
  ).toContain("--fail-under=41");
});

it("lets pytest find no test of a kind, and no other tool", () => {
  const exits = (selection: Parameters<typeof steps>[0]) =>
    steps(selection, { python }).map(({ command, args, noTestsExit }) => [
      [command, ...args.slice(0, 1)].join(" "),
      noTestsExit,
    ]);
  expect(exits({ kind: "integration", mode: "run" })).toEqual([
    ["vitest run", undefined],
    ["pytest --junitxml=out/test/integration/results/pytest.xml", 5],
  ]);
  expect(exits({ kind: "system", mode: "coverage" })).toEqual([
    ["vitest run", undefined],
    ["coverage run", 5],
    ["coverage html", undefined],
    ["coverage json", undefined],
    ["coverage report", undefined],
  ]);
  expect(
    exits({ kind: "unit", mode: "mutation" }).every(
      ([, exit]) => exit === undefined,
    ),
  ).toBe(true);
});

it("runs mutmut in each package set up for it, for the unit tests only, and gates the last run", () => {
  expect(pythonRuns({ mode: "mutation" })).toEqual([
    "packages/py/shop mutmut run",
    "packages/py/shop mutmut export-cicd-stats",
    "packages/py/stock mutmut run",
    "packages/py/stock mutmut export-cicd-stats",
  ]);
  const runs = steps({ kind: "unit", mode: "mutation" }, { python });
  expect(runs.map(({ mutationGate }) => mutationGate)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    81,
  ]);
  expect(runs.at(-1)?.env).toEqual({ HEGEL_DEFAULT_PROFILE: "ci" });
  // No package set up for mutmut: nothing to run and nothing to gate.
  expect(
    steps(
      { kind: "unit", mode: "mutation" },
      { python: { ...python, mutated: [] } },
    ),
  ).toHaveLength(1);
});

const e2e = ["bombadil", "schemathesis", "playwright"] as const;
const e2eRuns = (
  selection: Parameters<typeof steps>[0],
  setUp: Parameters<typeof steps>[1] = { e2e },
): string[] =>
  steps(selection, setUp).map(({ command, args }) =>
    [command, ...args].join(" "),
  );

it("runs each E2E tool the repository has set up, one after another", () => {
  expect(e2eRuns({ kind: "e2e", mode: "run" })).toEqual([
    "vitest run --config vitest.e2e.config.ts --project bombadil",
    "vitest run --config vitest.e2e.config.ts --project schemathesis",
    "playwright test",
  ]);
  expect(
    e2eRuns({ kind: "e2e", mode: "run" }, { e2e: ["playwright"], python }),
  ).toEqual(["playwright test"]);
  expect(
    steps({ kind: "e2e", mode: "run" }, { e2e }).map((step) => step.kind),
  ).toEqual(["e2e", "e2e", "e2e"]);
});

it("runs one E2E tool when it is named, and refuses one that is not set up", () => {
  expect(e2eRuns({ kind: "e2e", mode: "run", tool: "schemathesis" })).toEqual([
    "vitest run --config vitest.e2e.config.ts --project schemathesis",
  ]);
  expect(() =>
    steps(
      { kind: "e2e", mode: "run", tool: "bombadil" },
      { e2e: ["playwright"] },
    ),
  ).toThrow("this repository has not set up bombadil");
  expect(() => steps({ kind: "e2e", mode: "run" })).toThrow(
    "this repository has set up no E2E tool",
  );
  expect(() =>
    steps({ kind: "unit", mode: "run", tool: "playwright" }),
  ).toThrow("--tool picks an E2E tool; it needs e2e");
  expect(parseE2eTool("bombadil")).toBe("bombadil");
  expect(() => parseE2eTool("cypress")).toThrow(
    "expected one of bombadil, schemathesis, playwright",
  );
});

it("tells the E2E setup to count coverage, and has no E2E mutation run", () => {
  const counted = steps({ kind: "e2e", mode: "coverage" }, { e2e });
  expect(counted.map(({ env }) => env)).toEqual([
    { E2E_COVERAGE: "1" },
    { E2E_COVERAGE: "1" },
    { E2E_COVERAGE: "1" },
  ]);
  expect(steps({ kind: "e2e", mode: "run" }, { e2e })[0]?.env).toEqual({});
  expect(() => steps({ kind: "e2e", mode: "mutation" }, { e2e })).toThrow(
    "e2e has no mutation run",
  );
});

it("leaves the E2E tools out of a run that names no kind", () => {
  expect(
    steps({ mode: "coverage" }, { e2e }).some(({ kind }) => kind === "e2e"),
  ).toBe(false);
});

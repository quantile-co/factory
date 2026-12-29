import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  readMutmutStats,
  readTestDurations,
  readTestReports,
} from "./read-test-reports.ts";

let root: string;

function report(path: string, content: unknown): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-test-reports-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("reads nothing before any test task has run", () => {
  expect(readTestReports(root)).toEqual([]);
  expect(readTestDurations(root)).toEqual([]);
  expect(readMutmutStats(root)).toEqual([]);
});

it("names each number after the kind of test whose report it is in, with paths from the root", () => {
  const counted = (covered: number, total: number) => ({ covered, total });
  report("out/test/unit/coverage/typescript/coverage-summary.json", {
    total: { lines: counted(1, 2), branches: counted(1, 2) },
    [`${root}/packages/ts/shop/src/services/price.ts`]: {
      lines: counted(3, 4),
      branches: counted(1, 2),
    },
  });
  report("out/test/all/mutation/typescript/mutation.json", {
    files: {
      "packages/ts/shop/src/services/price.ts": {
        mutants: [
          { status: "Killed" },
          { status: "Survived" },
          { status: "CompileError" },
        ],
      },
    },
  });
  report("out/test/unit/results/vitest.json", {
    testResults: [
      {
        name: `${root}/packages/ts/shop/src/services/price.test.ts`,
        startTime: 1000,
        endTime: 2500,
      },
    ],
  });
  expect(readTestReports(root)).toEqual([
    {
      path: "packages/ts/shop/src/services/price.test.ts",
      test_seconds: 1.5,
    },
    {
      path: "packages/ts/shop/src/services/price.ts",
      unit_line_coverage: 75,
      unit_branch_coverage: 50,
      all_mutation_score: 50,
      all_mutants_survived: 1,
    },
  ]);
});

it("reads the Python reports: coverage.py, mutmut's files beside each source file, and pytest's JUnit file", () => {
  report("out/test/integration/coverage/python/coverage.json", {
    files: {
      "packages/py/shop/src/shop/adapters/sql.py": {
        summary: {
          covered_lines: 1,
          num_statements: 4,
          covered_branches: 0,
          num_branches: 0,
        },
      },
    },
  });
  report("out/test/unit/mutation/python/shop/src/shop/services/price.py.meta", {
    exit_code_by_key: { one: 1, two: 0, three: 33, four: null },
  });
  report(
    "out/test/unit/results/pytest.xml",
    `<testsuites><testsuite>
      <testcase file="packages/py/shop/tests/unit/test_price.py" time="0.25" />
      <testcase file="packages/py/shop/tests/unit/test_price.py" time="0.5" />
    </testsuite></testsuites>`,
  );
  expect(readTestReports(root)).toEqual([
    {
      path: "packages/py/shop/src/shop/adapters/sql.py",
      integration_line_coverage: 25,
      integration_branch_coverage: 100,
    },
    {
      path: "packages/py/shop/src/shop/services/price.py",
      unit_mutation_score: 33.3,
      unit_mutants_survived: 2,
    },
    { path: "packages/py/shop/tests/unit/test_price.py", test_seconds: 0.75 },
  ]);
});

it("reads a JUnit report with one test, which an XML parser would not give as a list", () => {
  report(
    "out/test/system/results/pytest.xml",
    '<testsuites><testsuite><testcase file="tests/test_job.py" time="2" /></testsuite></testsuites>',
  );
  expect(readTestDurations(root)).toEqual([
    { path: "tests/test_job.py", test_seconds: 2 },
  ]);
});

it("reads what mutmut exported for each Python package", () => {
  const stats = { killed: 8, timeout: 0, survived: 1, no_tests: 1 };
  report("out/test/unit/mutation/python/shop/mutmut-cicd-stats.json", stats);
  expect(readMutmutStats(root)).toEqual([stats]);
});

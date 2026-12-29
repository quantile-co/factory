import { expect, it } from "vitest";
import {
  readPlaywrightDurations,
  readPytestDurations,
  readVitestDurations,
  slowest,
} from "./read-test-durations.ts";

it("reads how long each Vitest file took, with paths from the root", () => {
  const report = {
    testResults: [
      {
        name: "/repo/packages/ts/traces/src/services/a.test.ts",
        startTime: 1000,
        endTime: 2234,
      },
    ],
  };

  expect(readVitestDurations(report, "/repo/")).toEqual([
    { path: "packages/ts/traces/src/services/a.test.ts", test_seconds: 1.23 },
  ]);
});

it("adds up the tests of a pytest file", () => {
  const cases = [
    { file: "packages/py/x/tests/unit/test_a.py", time: "0.25" },
    { file: "packages/py/x/tests/unit/test_a.py", time: "0.5" },
    { file: "packages/py/x/tests/unit/test_b.py", time: "0.004" },
  ];

  expect(readPytestDurations(cases)).toEqual([
    { path: "packages/py/x/tests/unit/test_a.py", test_seconds: 0.75 },
    { path: "packages/py/x/tests/unit/test_b.py", test_seconds: 0 },
  ]);
});

it("adds up every try of every test of a Playwright file, also inside a describe", () => {
  const test = (...durations: number[]) => ({
    tests: [{ results: durations.map((duration) => ({ duration })) }],
  });
  const file = "packages/ts/traces/src/pages/trace-page.playwright.ts";
  const report = {
    suites: [
      {
        file,
        specs: [test(1000)],
        suites: [{ file, specs: [test(200, 300)] }],
      },
    ],
  };

  expect(readPlaywrightDurations(report)).toEqual([
    { path: file, test_seconds: 1.5 },
  ]);
});

it("puts the slowest files first", () => {
  const rows = [1, 3, 2].map((test_seconds) => ({
    path: `${test_seconds}.test.ts`,
    test_seconds,
  }));

  expect(slowest(rows, 2).map((row) => row.path)).toEqual([
    "3.test.ts",
    "2.test.ts",
  ]);
});

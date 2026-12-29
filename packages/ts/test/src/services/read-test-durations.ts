import type { MapRow } from "./read-test-numbers.ts";

const seconds = (milliseconds: number) => Math.round(milliseconds / 10) / 100;

/** Vitest's JSON report: one entry for each test file, under its full path, with when it started and ended. */
export function readVitestDurations(
  report: {
    readonly testResults: readonly {
      readonly name: string;
      readonly startTime: number;
      readonly endTime: number;
    }[];
  },
  root: string,
): readonly MapRow[] {
  return report.testResults.map(({ name, startTime, endTime }) => ({
    path: name.replace(root, ""),
    test_seconds: seconds(endTime - startTime),
  }));
}

/** One `<testcase>` of pytest's JUnit report, as an XML parser hands it over: every value is text. */
export interface PytestCase {
  readonly file: string;
  readonly time: string;
}

/** pytest's JUnit report says how long each test took. A file takes what its tests take together. */
export function readPytestDurations(
  cases: readonly PytestCase[],
): readonly MapRow[] {
  const byFile = new Map<string, number>();
  for (const { file, time } of cases)
    byFile.set(file, (byFile.get(file) ?? 0) + Number(time) * 1000);
  return [...byFile].map(([path, milliseconds]) => ({
    path,
    test_seconds: seconds(milliseconds),
  }));
}

/** A group of tests in Playwright's JSON report: a file, or a `describe` inside one. */
export interface PlaywrightSuite {
  /** From the root of the repository. */
  readonly file: string;
  readonly specs?: readonly {
    readonly tests: readonly {
      readonly results: readonly { readonly duration: number }[];
    }[];
  }[];
  readonly suites?: readonly PlaywrightSuite[];
}

const durationOf = (suite: PlaywrightSuite): number =>
  (suite.specs ?? [])
    .flatMap((spec) =>
      spec.tests.flatMap((test) =>
        test.results.map((result) => result.duration),
      ),
    )
    .reduce((sum, each) => sum + each, 0) +
  (suite.suites ?? []).reduce((sum, inner) => sum + durationOf(inner), 0);

/** Playwright's JSON report: at the top one suite for each test file, with every try of every test below it. */
export function readPlaywrightDurations(report: {
  readonly suites: readonly PlaywrightSuite[];
}): readonly MapRow[] {
  return report.suites.map((suite) => ({
    path: suite.file,
    test_seconds: seconds(durationOf(suite)),
  }));
}

/** The slowest test files first. */
export function slowest(
  rows: readonly MapRow[],
  howMany: number,
): readonly MapRow[] {
  return rows
    .toSorted(
      (one, other) => Number(other.test_seconds) - Number(one.test_seconds),
    )
    .slice(0, howMany);
}

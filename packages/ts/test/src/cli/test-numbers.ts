// What the test runs measured, for `factory build codecharta`, which puts it
// on the map. It reads the reports in out/test/ and runs nothing itself:
// `factory test` writes them, with --coverage and --mutation for those
// numbers. Without a report its columns are empty.
import {
  readTestDurations,
  readTestReports,
} from "../adapters/read-test-reports.ts";
import { slowest } from "../services/read-test-durations.ts";
import type { MapRow } from "../services/read-test-numbers.ts";

export interface TestNumbers {
  /** One row for each file a report has numbers for. */
  readonly rows: readonly MapRow[];
  /** The test files that took longest, the slowest first. */
  readonly slowest: readonly MapRow[];
}

/** `root` is the root of the repository. */
export function testNumbers(root: string): TestNumbers {
  return {
    rows: readTestReports(root),
    slowest: slowest(readTestDurations(root), 5),
  };
}

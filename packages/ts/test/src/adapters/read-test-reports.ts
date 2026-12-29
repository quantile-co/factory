// The reports the test runs leave in out/test/, read into rows for the
// CodeCharta map. A report is missing until the task that writes it has run.
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { XMLParser } from "fast-xml-parser";
import {
  type PytestCase,
  readPlaywrightDurations,
  readPytestDurations,
  readVitestDurations,
} from "../services/read-test-durations.ts";
import {
  type MapRow,
  mergeRows,
  type MutmutMeta,
  type MutmutStats,
  nameAfter,
  type PythonCoverage,
  readPythonCoverage,
  readPythonMutation,
  readTypescriptCoverage,
  readTypescriptMutation,
  type StrykerReport,
  type TestKind,
  testKinds,
  type TestNumbers,
} from "../services/read-test-numbers.ts";

/** What a report holds, or nothing when the task that writes it has not run. */
function read<Row>(
  root: string,
  path: string,
  // A converter names the report it reads, whichever that is.
  convert: (report: never) => readonly Row[],
): readonly Row[] {
  const file = join(root, path);
  if (!existsSync(file)) return [];
  // Each report is written by the tool its converter is named after.
  return convert(JSON.parse(readFileSync(file, "utf8")) as never);
}

/** mutmut keeps a .meta file next to its copy of each source file: <folder>/<package>/src/… */
function readMutmut(root: string, folder: string): readonly TestNumbers[] {
  return globSync("*/src/**/*.py.meta", { cwd: join(root, folder) }).map(
    (meta) => {
      const [name = "", ...rest] = meta.replace(/\.meta$/u, "").split("/");
      // mutmut writes this file.
      const report = JSON.parse(
        readFileSync(join(root, folder, meta), "utf8"),
      ) as MutmutMeta;
      return readPythonMutation(
        `packages/py/${name}/${rest.join("/")}`,
        report,
      );
    },
  );
}

type CoverageSummary = Parameters<typeof readTypescriptCoverage>[0];

/** What `factory test <kind>` wrote into out/test/<kind>/ with --coverage and --mutation. */
function readKind(root: string, kind: TestKind): readonly MapRow[] {
  const e2e = kind.startsWith("e2e_");
  const out = `out/test/${kind.replace("_", "/")}/`;
  const numbers = [
    // An E2E report is about TypeScript only, so it has no folder for the language.
    read(
      root,
      `${out}coverage/${e2e ? "" : "typescript/"}coverage-summary.json`,
      (summary: CoverageSummary) => readTypescriptCoverage(summary, `${root}/`),
    ),
    read(
      root,
      `${out}coverage/python/coverage.json`,
      (report: PythonCoverage) => readPythonCoverage(report),
    ),
    read(
      root,
      `${out}mutation/typescript/mutation.json`,
      (report: StrykerReport) => readTypescriptMutation(report),
    ),
    readMutmut(root, `${out}mutation/python/`),
  ];
  return numbers.flatMap((files) => nameAfter(kind, files));
}

/** The `<testcase>` elements of a JUnit report, or none when the task that writes it has not run. */
function readJunit(root: string, path: string): readonly PytestCase[] {
  const file = join(root, path);
  if (!existsSync(file)) return [];
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    isArray: (name) => name === "testsuite" || name === "testcase",
  });
  // pytest's JUnit report, with the two elements above always as lists.
  const report = parser.parse(readFileSync(file, "utf8")) as {
    testsuites?: { testsuite?: { testcase?: PytestCase[] }[] };
  };
  return (report.testsuites?.testsuite ?? []).flatMap(
    (suite) => suite.testcase ?? [],
  );
}

type VitestReport = Parameters<typeof readVitestDurations>[0];
type PlaywrightReport = Parameters<typeof readPlaywrightDurations>[0];

/**
 * How long each test file took, the last time its task ran: the tests of
 * `factory test`, and Playwright's. `root` is the root of the repository.
 */
export function readTestDurations(root: string): readonly MapRow[] {
  const inProcess = ["unit", "integration", "system"].flatMap((kind) => [
    ...read(
      root,
      `out/test/${kind}/results/vitest.json`,
      (report: VitestReport) => readVitestDurations(report, `${root}/`),
    ),
    ...readPytestDurations(
      readJunit(root, `out/test/${kind}/results/pytest.xml`),
    ),
  ]);
  const playwright = read(
    root,
    "out/test/e2e/playwright/report.json",
    (report: PlaywrightReport) => readPlaywrightDurations(report),
  );
  return [...inProcess, ...playwright];
}

/** The numbers of every report that exists, one row for each file. `root` is the root of the repository. */
export function readTestReports(root: string): readonly MapRow[] {
  return mergeRows(
    ...testKinds.map((kind) => readKind(root, kind)),
    readTestDurations(root),
  );
}

/** What `mutmut export-cicd-stats` wrote for each Python package that has mutation testing. */
export function readMutmutStats(root: string): readonly MutmutStats[] {
  const folder = "out/test/unit/mutation/python/";
  return globSync("*/mutmut-cicd-stats.json", {
    cwd: join(root, folder),
  }).map(
    (file) =>
      // mutmut writes this file.
      JSON.parse(readFileSync(join(root, folder, file), "utf8")) as MutmutStats,
  );
}

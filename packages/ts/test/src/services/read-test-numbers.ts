/** What one kind of test says about one file. A number is left out when no report has it. */
export interface TestNumbers {
  /** From the root of the repository. */
  readonly path: string;
  readonly line_coverage?: number;
  readonly branch_coverage?: number;
  readonly mutation_score?: number;
  readonly mutants_survived?: number;
}

/** The kinds of test that are measured apart, and `all`: all of them together. E2E is measured once for each tool that can be, and has coverage only. */
export const testKinds = [
  "unit",
  "integration",
  "system",
  "e2e_playwright",
  "e2e_schemathesis",
  "all",
] as const;
export type TestKind = (typeof testKinds)[number];

/** A row of the map: the same numbers, with the kind of test in front of each name. */
export type MapRow = { readonly path: string } & Readonly<
  Record<string, number | string>
>;

/** Puts the kind of test in front of every column: `line_coverage` becomes `unit_line_coverage`. */
export function nameAfter(
  kind: TestKind,
  files: readonly TestNumbers[],
): readonly MapRow[] {
  return files.map(({ path, ...numbers }) => ({
    path,
    ...Object.fromEntries(
      Object.entries(numbers).map(([name, value]) => [
        `${kind}_${name}`,
        value,
      ]),
    ),
  }));
}

const round = (share: number) => Math.round(share * 1000) / 10;
/** A share as a percentage. A file with nothing to cover or to change counts as fully done. */
const percent = (part: number, whole: number) =>
  whole === 0 ? 100 : round(part / whole);

interface Counted {
  readonly total: number;
  readonly covered: number;
}

/** Vitest's coverage-summary.json: one entry for each file, under its full path, and one named "total". */
export function readTypescriptCoverage(
  summary: Readonly<
    Record<string, { readonly lines: Counted; readonly branches: Counted }>
  >,
  root: string,
): readonly TestNumbers[] {
  return Object.entries(summary)
    .filter(([path]) => path !== "total")
    .map(([path, { lines, branches }]) => ({
      path: path.replace(root, ""),
      line_coverage: percent(lines.covered, lines.total),
      branch_coverage: percent(branches.covered, branches.total),
    }));
}

/** coverage.py's coverage.json. */
export interface PythonCoverage {
  readonly files: Readonly<
    Record<
      string,
      {
        readonly summary: {
          readonly covered_lines: number;
          readonly num_statements: number;
          readonly covered_branches: number;
          readonly num_branches: number;
        };
      }
    >
  >;
}

/** coverage.py's coverage.json. Its paths are from the root of the repository already. */
export function readPythonCoverage({
  files,
}: PythonCoverage): readonly TestNumbers[] {
  return Object.entries(files).map(([path, { summary }]) => ({
    path,
    line_coverage: percent(summary.covered_lines, summary.num_statements),
    branch_coverage: percent(summary.covered_branches, summary.num_branches),
  }));
}

/** A change the tests noticed, and a change they did not. Anything else (a change that would not compile) is not counted. */
const noticed = new Set(["Killed", "Timeout"]);
const missed = new Set(["Survived", "NoCoverage"]);

/** The share of changes the tests noticed, and how many they missed. */
function score(path: string, statuses: readonly string[]): TestNumbers {
  const killed = statuses.filter((status) => noticed.has(status)).length;
  const survived = statuses.filter((status) => missed.has(status)).length;
  return {
    path,
    mutation_score: percent(killed, killed + survived),
    mutants_survived: survived,
  };
}

/** Stryker's mutation.json: every changed file, with one status for each change made to it. */
export interface StrykerReport {
  readonly files: Readonly<
    Record<string, { readonly mutants: readonly { readonly status: string }[] }>
  >;
}

export function readTypescriptMutation(
  report: StrykerReport,
): readonly TestNumbers[] {
  return Object.entries(report.files).map(([path, { mutants }]) =>
    score(
      path,
      mutants.map((mutant) => mutant.status),
    ),
  );
}

/** How mutmut writes down what happened to a change: the exit code of the test run. */
function statusOf(exitCode: number | null): string {
  if (exitCode === 0) return "Survived";
  // 33: no test ran the changed function.
  if (exitCode === 33) return "NoCoverage";
  // Null: the change was not tried. 34 and 37: skipped, or refused by the type checker.
  if (exitCode === null || exitCode === 34 || exitCode === 37)
    return "NotCounted";
  return "Killed";
}

/** One of mutmut's .meta files: the exit code of the test run for every change it made to one source file. */
export interface MutmutMeta {
  readonly exit_code_by_key: Readonly<Record<string, number | null>>;
}

export function readPythonMutation(
  path: string,
  meta: MutmutMeta,
): TestNumbers {
  return score(path, Object.values(meta.exit_code_by_key).map(statusOf));
}

/** One row for each file, with whatever numbers the reports had for it. */
export function mergeRows(
  ...reports: readonly (readonly MapRow[])[]
): readonly MapRow[] {
  const byPath = new Map<string, MapRow>();
  for (const row of reports.flat())
    byPath.set(row.path, { ...byPath.get(row.path), ...row });
  return [...byPath.values()].toSorted((one, other) =>
    one.path.localeCompare(other.path),
  );
}

/** What `mutmut export-cicd-stats` writes for one package. */
export interface MutmutStats {
  readonly killed: number;
  readonly timeout: number;
  readonly survived: number;
  readonly no_tests: number;
}

/** The Python mutation score over every package: the changes noticed, out of those noticed and missed. */
export function totalPythonMutationScore(
  packages: readonly MutmutStats[],
): number {
  const sum = (count: (stats: MutmutStats) => number): number =>
    packages.reduce((total, stats) => total + count(stats), 0);
  const killed = sum((stats) => stats.killed + stats.timeout);
  return percent(
    killed,
    killed + sum((stats) => stats.survived + stats.no_tests),
  );
}

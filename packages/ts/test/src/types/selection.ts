// What `factory test` is asked to run: a kind of test and how to run it, and
// the tool runs that makes. TypeScript's tests run with Vitest and Stryker,
// and a repository that has Python also runs pytest, coverage.py and mutmut.
import { AppError } from "@quantile-co/factory-utils/errors.ts";

/**
 * unit: rings 1 and 2 with fakes. integration: one adapter against the real
 * thing it talks to. system: an entry point with everything behind it real.
 * all: every test in one run, only to measure what any of them reaches.
 */
const kinds = ["unit", "integration", "system", "all"] as const;
export type Kind = (typeof kinds)[number];

/**
 * run: the tests pass or fail. coverage: they also meet the kind's coverage
 * gate. mutation: the code is changed in small ways, and enough of the
 * changes must fail a test.
 */
export type Mode = "run" | "coverage" | "mutation";

export interface Selection {
  /** One kind; without it, every kind the mode has. */
  readonly kind?: Kind;
  readonly mode: Mode;
}

/**
 * What `factory test` needs to know about a repository's Python. The gates
 * are percentages a run may not fall below, where the tool has no setting of
 * its own: `[tool.factory.test]` in the root pyproject.toml.
 */
export interface PythonTests {
  readonly gates: {
    /** Lines and branches of everything, by every test together. */
    readonly allCoverage: number;
    /** Lines and branches of adapters, by the integration tests. */
    readonly integrationCoverage: number;
    /** Lines and branches of entry points, by the system tests. */
    readonly systemCoverage: number;
    /** The share of changes to rings 1 and 2 that a unit test notices. */
    readonly unitMutation: number;
  };
  /** The folders, from the root, of the packages mutmut is set up for. */
  readonly mutated: readonly string[];
}

/** One run of a dev dependency the repository installs. */
export interface Step {
  readonly kind: Kind;
  /**
   * Where the tool comes from: the root package.json's dev dependencies, or
   * the uv workspace's.
   */
  readonly from: "node" | "python";
  readonly command: string;
  readonly args: readonly string[];
  /** The folder to run in, from the root; the root itself without one. */
  readonly directory?: string;
  /**
   * After this run, the Python mutation score over every package may not be
   * below this percentage. mutmut has no way of its own to fail a run.
   */
  readonly mutationGate?: number;
  /** Variables the run adds to the command's own. */
  readonly env: Readonly<Record<string, string>>;
  /**
   * Whether the run may only happen where it cannot change the machine. A
   * mutation run of anything but unit tests runs changed code that deletes
   * and writes real files, in places the change itself may pick.
   */
  readonly sandboxed: boolean;
}

export function parseKind(value: string): Kind {
  const kind = kinds.find((name) => name === value);
  if (kind === undefined)
    throw new AppError("invalid", `expected one of ${kinds.join(", ")}`);
  return kind;
}

/** The unit tests use the tool's default config file. */
function configFile(tool: string, kind: Kind, extension: string): string[] {
  return kind === "unit" ? [] : [`${tool}.${kind}.config.${extension}`];
}

function step(kind: Kind, mode: Mode): Step {
  if (mode === "mutation")
    return {
      kind,
      from: "node",
      command: "stryker",
      args: ["run", ...configFile("stryker", kind, "json")],
      // Hegel then generates the same inputs on every run, so the score
      // does not move between runs.
      env: { HEGEL_DEFAULT_PROFILE: "ci" },
      sandboxed: kind !== "unit",
    };
  const config = configFile("vitest", kind, "ts");
  return {
    kind,
    from: "node",
    command: "vitest",
    args: [
      "run",
      ...config.flatMap((file) => ["--config", file]),
      ...(mode === "coverage" ? ["--coverage"] : []),
    ],
    env: {},
    sandboxed: false,
  };
}

/** The folders whose lines count for a kind; every folder for `all`. */
const measured: Readonly<Record<Kind, string | undefined>> = {
  unit: "*/services/*,*/types/*,*/utils/*",
  integration: "*/adapters/*,*/_adapters/*",
  system: "*/jobs/*,*/cli/*",
  all: undefined,
};

/** What pytest is told so it runs one kind and writes that kind's report. */
function pytestArgs(kind: Kind): readonly string[] {
  // pyproject.toml's own options are the unit tests'.
  if (kind === "unit") return [];
  return [
    `--junitxml=out/test/${kind}/results/pytest.xml`,
    "-m",
    // No marker excludes anything: every test, the E2E ones too.
    kind === "all" ? "e2e or not e2e" : kind,
  ];
}

function coverageGate(kind: Kind, gates: PythonTests["gates"]): string[] {
  const gate = {
    // fail_under in [tool.coverage.report] is the unit tests' gate.
    unit: undefined,
    integration: gates.integrationCoverage,
    system: gates.systemCoverage,
    all: gates.allCoverage,
  }[kind];
  return gate === undefined ? [] : [`--fail-under=${gate}`];
}

/** pytest under coverage.py, its two reports, then the kind's gate. */
function pythonCoverage(kind: Kind, { gates }: PythonTests): readonly Step[] {
  const out = `out/test/${kind}/coverage/python`;
  const folders = measured[kind];
  const include = folders === undefined ? [] : [`--include=${folders}`];
  const coverage = (...args: readonly string[]): Step => ({
    kind,
    from: "python",
    command: "coverage",
    args,
    env: { COVERAGE_FILE: `${out}/.coverage` },
    sandboxed: false,
  });
  return [
    coverage("run", "-m", "pytest", ...pytestArgs(kind)),
    coverage("html", ...include, "--fail-under=0", "-d", out),
    coverage(
      "json",
      ...include,
      "--fail-under=0",
      "-o",
      `${out}/coverage.json`,
    ),
    coverage("report", ...include, ...coverageGate(kind, gates)),
  ];
}

/**
 * mutmut in each package that is set up for it, then the gate on all of them
 * together. Like the spec, Python has mutation tests of the unit kind only.
 */
function pythonMutation({ gates, mutated }: PythonTests): readonly Step[] {
  const runs = mutated.flatMap((directory) =>
    [["run"], ["export-cicd-stats"]].map((args): Step => ({
      kind: "unit",
      from: "python",
      command: "mutmut",
      args,
      directory,
      env: { HEGEL_DEFAULT_PROFILE: "ci" },
      sandboxed: false,
    })),
  );
  return runs.map((run, index) =>
    index === runs.length - 1
      ? { ...run, mutationGate: gates.unitMutation }
      : run,
  );
}

function pythonSteps(
  kind: Kind,
  mode: Mode,
  python: PythonTests,
): readonly Step[] {
  if (mode === "mutation") return kind === "unit" ? pythonMutation(python) : [];
  if (mode === "coverage") return pythonCoverage(kind, python);
  return [
    {
      kind,
      from: "python",
      command: "pytest",
      args: pytestArgs(kind),
      env: {},
      sandboxed: false,
    },
  ];
}

/**
 * The runs a selection makes, in order. Without a kind: unit, integration
 * and system, and for coverage and mutation also all of them together. Each
 * kind runs TypeScript's tests and then, in a repository with `python`, its
 * Python ones.
 */
export function steps(
  { kind, mode }: Selection,
  python?: PythonTests,
): readonly Step[] {
  if (kind === "all" && mode === "run")
    throw new AppError(
      "invalid",
      "all is every test in one run, to measure them together; it needs --coverage or --mutation",
    );
  const selected =
    kind === undefined
      ? kinds.filter((name) => name !== "all" || mode !== "run")
      : [kind];
  return selected.flatMap((name) => [
    step(name, mode),
    ...(python === undefined ? [] : pythonSteps(name, mode, python)),
  ]);
}

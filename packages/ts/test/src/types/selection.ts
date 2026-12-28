// What `factory test` is asked to run: a kind of test and how to run it, and
// the tool runs that makes.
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

/** One run of a dev dependency of the root package.json. */
export interface Step {
  readonly kind: Kind;
  readonly command: "vitest" | "stryker";
  readonly args: readonly string[];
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

/**
 * The runs a selection makes, in order. Without a kind: unit, integration
 * and system, and for coverage and mutation also all of them together.
 */
export function steps({ kind, mode }: Selection): readonly Step[] {
  if (kind === "all" && mode === "run")
    throw new AppError(
      "invalid",
      "all is every test in one run, to measure them together; it needs --coverage or --mutation",
    );
  const selected =
    kind === undefined
      ? kinds.filter((name) => name !== "all" || mode !== "run")
      : [kind];
  return selected.map((name) => step(name, mode));
}

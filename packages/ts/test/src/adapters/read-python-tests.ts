// What `factory test` reads about a repository's Python from its
// pyproject.toml files. A repository without a root pyproject.toml has no
// Python, and `factory test` then starts none.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "smol-toml";
import {
  type CodeKind,
  codeKinds,
  type PythonTests,
  pythonRings,
} from "../types/selection.ts";

/** The gates of Factory's seed, for a repository that removed one. */
const seeded: PythonTests["gates"] = {
  allCoverage: 70,
  integrationCoverage: 40,
  systemCoverage: 70,
  unitMutation: 80,
};

const names: Readonly<Record<keyof PythonTests["gates"], string>> = {
  allCoverage: "all-coverage",
  integrationCoverage: "integration-coverage",
  systemCoverage: "system-coverage",
  unitMutation: "unit-mutation",
};

type Table = Readonly<Record<string, unknown>>;

const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null;

/** The table at `path` in a parsed TOML file, or nothing. */
function table(document: unknown, path: readonly string[]): Table | undefined {
  let current: unknown = document;
  for (const name of path) {
    if (!isTable(current)) return undefined;
    current = current[name];
  }
  return isTable(current) ? current : undefined;
}

const read = (file: string): unknown => parse(readFileSync(file, "utf8"));

/** `[tool.factory.test]` in the root pyproject.toml. */
function gates(root: string): PythonTests["gates"] {
  const written = table(read(join(root, "pyproject.toml")), [
    "tool",
    "factory",
    "test",
  ]);
  const gate = (name: keyof typeof seeded): number => {
    const value = written?.[names[name]];
    return typeof value === "number" ? value : seeded[name];
  };
  return {
    allCoverage: gate("allCoverage"),
    integrationCoverage: gate("integrationCoverage"),
    systemCoverage: gate("systemCoverage"),
    unitMutation: gate("unitMutation"),
  };
}

/** The packages whose pyproject.toml has a `[tool.mutmut]` table. */
function mutated(root: string): readonly string[] {
  return globSync(
    ["apps/py/*/pyproject.toml", "packages/py/*/pyproject.toml"],
    {
      cwd: root,
    },
  )
    .toSorted()
    .filter(
      (file) => table(read(join(root, file)), ["tool", "mutmut"]) !== undefined,
    )
    .map((file) => dirname(file));
}

/**
 * The kinds that have a Python file in one of their folders, in a package's
 * src. Fakes are not shipped and count for no kind, like the tests.
 */
function measured(root: string): readonly CodeKind[] {
  return codeKinds.filter((kind) => {
    const rings = pythonRings[kind];
    const inRing = rings === undefined ? "" : `{${rings.join(",")}}/**/`;
    return (
      globSync(`{apps,packages}/py/*/src/**/${inRing}*.py`, {
        cwd: root,
        exclude: ["**/fakes/**"],
      }).length > 0
    );
  });
}

/** `root` is the root of the repository. */
export function readPythonTests(root: string): PythonTests | undefined {
  if (!existsSync(join(root, "pyproject.toml"))) return undefined;
  return {
    gates: gates(root),
    mutated: mutated(root),
    measured: measured(root),
  };
}

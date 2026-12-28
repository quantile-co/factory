// A PackageFinder on disk: the root pyproject.toml for the horizontal list,
// and each package's own pyproject.toml and source folder under apps/py/
// and packages/py/.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type {
  FoundPackages,
  PackageFinder,
} from "../services/package-finder.ts";
import {
  moduleName,
  type PythonPackage,
  type Tier,
} from "../types/python-package.ts";

const places: readonly (readonly [string, Tier])[] = [
  ["apps/py", "app"],
  ["packages/py", "vertical"],
];

const isTable = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The table at `path` of the TOML file `file`, or undefined when a step is
// missing.
function tableAt(
  file: string,
  path: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  let value: unknown;
  try {
    value = parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new AppError(
      "invalid",
      `Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  for (const name of path) {
    if (!isTable(value)) return undefined;
    value = value[name];
  }
  return isTable(value) ? value : undefined;
}

function directories(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => statSync(join(folder, name)).isDirectory())
    .sort();
}

export class NodePackageFinder implements PackageFinder {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  find(): FoundPackages {
    const rootFile = join(this.#root, "pyproject.toml");
    if (!existsSync(rootFile)) return { packages: [], horizontal: [] };
    const horizontal = tableAt(rootFile, ["tool", "factory"])?.horizontal ?? [];
    if (
      !Array.isArray(horizontal) ||
      !horizontal.every((item) => typeof item === "string")
    )
      throw new AppError(
        "invalid",
        "pyproject.toml: tool.factory.horizontal must be a list of module names",
      );
    return {
      packages: places.flatMap(([place, tier]) =>
        directories(join(this.#root, place))
          .filter((name) =>
            existsSync(join(this.#root, place, name, "pyproject.toml")),
          )
          .map((name) => this.#read(`${place}/${name}`, tier)),
      ),
      horizontal,
    };
  }

  #read(folder: string, tier: Tier): PythonPackage {
    const file = join(this.#root, folder, "pyproject.toml");
    const name = tableAt(file, ["project"])?.name;
    if (typeof name !== "string" || name === "")
      throw new AppError(
        "invalid",
        `${folder}/pyproject.toml has no project.name`,
      );
    const importName = moduleName(name);
    const source = join(this.#root, folder, "src", importName);
    const folders = directories(source).filter(
      (item) => item !== "__pycache__",
    );
    const withFakes = ["adapters", "_adapters"].find((item) =>
      existsSync(join(source, item, "fakes")),
    );
    return {
      module: importName,
      folder,
      tier,
      folders,
      ...(withFakes === undefined
        ? {}
        : { fakes: `${importName}.${withFakes}.fakes` }),
    };
  }
}

// Ruff's list of modules that only tests may import: the fakes folder of
// every package that has one. Ruff's per-file-ignores, written by hand, let
// tests and the fakes themselves import them.
import type { PythonPackage } from "../types/python-package.ts";
import type { Setting } from "../types/setting.ts";

export function banFakes(packages: readonly PythonPackage[]): Setting[] {
  return [
    {
      file: "ruff.toml",
      table: ["lint", "flake8-tidy-imports"],
      key: "banned-api",
      value: Object.fromEntries(
        packages.flatMap(({ fakes }) =>
          fakes === undefined
            ? []
            : [[fakes, { msg: "Fakes are only for tests." }]],
        ),
      ),
    },
  ];
}

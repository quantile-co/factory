// The lists of package names Import Linter needs. It takes no patterns for
// package names, so they are written out; the contracts themselves are
// written by hand in pyproject.toml.
import type { PythonPackage } from "../types/python-package.ts";
import type { Setting } from "../types/setting.ts";

const file = "pyproject.toml";
const contracts = ["tool", "importlinter", "contracts"];
// The rings of a vertical domain an app may not import: it mounts entry
// points only.
const notForApps = ["types", "services", "utils"];

export function listContractSettings(
  packages: readonly PythonPackage[],
): Setting[] {
  const modules = (tier?: PythonPackage["tier"]): string[] =>
    packages
      .filter((item) => tier === undefined || item.tier === tier)
      .map((item) => item.module);
  const apps = modules("app");
  // Each line may only use the lines after it. Apps never use each other; a
  // vertical domain may use one it lists; so may a horizontal one.
  const tiers = [
    apps.join(" | "),
    modules("vertical").join(" : "),
    modules("horizontal").join(" : "),
  ];
  return [
    {
      file,
      table: ["tool", "importlinter"],
      key: "root_packages",
      value: modules(),
    },
    {
      file,
      table: contracts,
      named: "Tiers",
      key: "layers",
      value: tiers.filter((tier) => tier !== ""),
    },
    {
      file,
      table: contracts,
      named: "Rings inside a domain",
      key: "containers",
      value: packages
        .filter((item) => item.tier !== "app")
        .map((item) => item.module),
    },
    {
      file,
      table: contracts,
      named: "Apps mount entry points",
      key: "source_modules",
      value: apps,
    },
    {
      file,
      table: contracts,
      named: "Apps mount entry points",
      key: "forbidden_modules",
      value: packages
        .filter((item) => item.tier === "vertical")
        .flatMap((item) =>
          notForApps
            .filter((folder) => item.folders.includes(folder))
            .map((folder) => `${item.module}.${folder}`),
        ),
    },
    {
      file,
      table: contracts,
      named: "No circles",
      key: "ancestors",
      value: modules(),
    },
  ];
}

import { expect, it } from "vitest";
import type { PythonPackage, Tier } from "../types/python-package.ts";
import type { SettingValue } from "../types/setting.ts";
import { listContractSettings } from "./list-contract-settings.ts";

function item(
  module: string,
  tier: Tier,
  folders: readonly string[],
): PythonPackage {
  return { module, folder: `packages/py/${module}`, tier, folders };
}

const packages = [
  item("acme_anomalies", "vertical", [
    "types",
    "services",
    "_adapters",
    "jobs",
  ]),
  item("acme_config", "horizontal", ["adapters"]),
  item("acme_forecasts", "vertical", ["services", "utils", "cli"]),
  item("acme_queues", "horizontal", ["adapters", "types"]),
  item("acme_web", "app", []),
  item("acme_worker", "app", []),
];

function valueOf(key: string, named?: string): SettingValue | undefined {
  return listContractSettings(packages).find(
    (setting) => setting.key === key && setting.named === named,
  )?.value;
}

it("lists every package as a root package and for the circle rule", () => {
  const all = packages.map(({ module }) => module);
  expect(valueOf("root_packages")).toEqual(all);
  expect(valueOf("ancestors", "No circles")).toEqual(all);
});

it("orders the tiers from apps down to horizontal domains", () => {
  expect(valueOf("layers", "Tiers")).toEqual([
    "acme_web | acme_worker",
    "acme_anomalies : acme_forecasts",
    "acme_config : acme_queues",
  ]);
});

it("leaves out a tier that has no package", () => {
  expect(
    listContractSettings([item("acme_config", "horizontal", [])]).find(
      ({ key }) => key === "layers",
    )?.value,
  ).toEqual(["acme_config"]);
});

it("applies the rings to domains and not to apps", () => {
  expect(valueOf("containers", "Rings inside a domain")).toEqual([
    "acme_anomalies",
    "acme_config",
    "acme_forecasts",
    "acme_queues",
  ]);
});

it("keeps apps out of the inner rings each vertical domain has", () => {
  expect(valueOf("source_modules", "Apps mount entry points")).toEqual([
    "acme_web",
    "acme_worker",
  ]);
  // A horizontal domain's types stay open to apps.
  expect(valueOf("forbidden_modules", "Apps mount entry points")).toEqual([
    "acme_anomalies.types",
    "acme_anomalies.services",
    "acme_forecasts.services",
    "acme_forecasts.utils",
  ]);
});

it("writes every list into pyproject.toml", () => {
  expect(
    listContractSettings(packages).every(
      ({ file }) => file === "pyproject.toml",
    ),
  ).toBe(true);
});

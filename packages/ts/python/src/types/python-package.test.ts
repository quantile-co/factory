import { expect, it } from "vitest";
import {
  moduleName,
  type PythonPackage,
  placePackages,
} from "./python-package.ts";

function found(module: string, tier: "app" | "vertical"): PythonPackage {
  return { module, folder: `packages/py/${module}`, tier, folders: [] };
}

it("imports a project by its name with underscores", () => {
  expect(moduleName("acme-import-linter")).toBe("acme_import_linter");
});

it("places the listed packages in the horizontal tier and sorts by module", () => {
  expect(
    placePackages(
      [
        found("acme_worker", "app"),
        found("acme_config", "vertical"),
        found("acme_anomalies", "vertical"),
      ],
      ["acme_config"],
    ).map(({ module, tier }) => `${module} ${tier}`),
  ).toEqual([
    "acme_anomalies vertical",
    "acme_config horizontal",
    "acme_worker app",
  ]);
});

it("refuses a horizontal domain that does not exist", () => {
  expect(() =>
    placePackages(
      [found("acme_config", "vertical")],
      ["acme_queues", "acme_b"],
    ),
  ).toThrow(
    "pyproject.toml lists horizontal domains that don't exist: acme_b, acme_queues",
  );
});

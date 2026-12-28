import { expect, it } from "vitest";
import type { PythonPackage } from "../types/python-package.ts";
import { banFakes } from "./ban-fakes.ts";

function domain(module: string, fakes?: string): PythonPackage {
  return {
    module,
    folder: `packages/py/${module}`,
    tier: "vertical",
    folders: [],
    fakes,
  };
}

it("lists only the packages that have fakes, in Ruff's own file", () => {
  expect(
    banFakes([
      domain("acme_anomalies", "acme_anomalies._adapters.fakes"),
      domain("acme_config"),
      domain("acme_queues", "acme_queues.adapters.fakes"),
    ]),
  ).toEqual([
    {
      file: "ruff.toml",
      table: ["lint", "flake8-tidy-imports"],
      key: "banned-api",
      value: {
        "acme_anomalies._adapters.fakes": { msg: "Fakes are only for tests." },
        "acme_queues.adapters.fakes": { msg: "Fakes are only for tests." },
      },
    },
  ]);
});

it("bans nothing when no package has fakes", () => {
  expect(banFakes([domain("acme_config")])[0]?.value).toEqual({});
});

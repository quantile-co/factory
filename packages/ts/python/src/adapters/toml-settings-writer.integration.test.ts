import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Setting } from "../types/setting.ts";
import { TomlSettingsWriter } from "./toml-settings-writer.ts";

const pyproject = `# The Python half of the repository.
[tool.factory]
horizontal = ["acme_config"]

# factory python rules writes root_packages.
[tool.importlinter]
root_packages = []
include_external_packages = true

# Each line may only use the lines after it.
[[tool.importlinter.contracts]]
name = "Tiers"
type = "layers"
layers = [
    "old_app",
    "old_domain",
]
broken_contract_guidance = "An app may use any domain."

[[tool.importlinter.contracts]]
name = "No circles" # siblings
type = "acyclic_siblings"
ancestors = []
`;

const ruff = `line-length = 120

[lint]
select = ["E", "TID251"]

[lint.flake8-tidy-imports]
ban-relative-imports = "all"

# factory python rules writes this list.
[lint.flake8-tidy-imports.banned-api]

[lint.per-file-ignores]
"*_test.py" = ["TID251"]
`;

const contracts = ["tool", "importlinter", "contracts"];
const fake = { msg: "Fakes are only for tests." };
const settings: Setting[] = [
  {
    file: "pyproject.toml",
    table: ["tool", "importlinter"],
    key: "root_packages",
    value: ["acme_anomalies", "acme_config", "acme_worker"],
  },
  {
    file: "pyproject.toml",
    table: contracts,
    named: "Tiers",
    key: "layers",
    value: ["acme_worker", "acme_anomalies", "acme_config"],
  },
  {
    file: "pyproject.toml",
    table: contracts,
    named: "No circles",
    key: "ancestors",
    value: ["acme_anomalies", "acme_config", "acme_worker"],
  },
  {
    file: "ruff.toml",
    table: ["lint", "flake8-tidy-imports"],
    key: "banned-api",
    value: {
      "acme_anomalies._adapters.fakes": fake,
      "acme_config.adapters.fakes": fake,
    },
  },
];

let root: string;

const read = (file: string): string => readFileSync(join(root, file), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-python-writer-"));
  writeFileSync(join(root, "pyproject.toml"), pyproject);
  writeFileSync(join(root, "ruff.toml"), ruff);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("writes the values and keeps every comment and other line", () => {
  const writer = new TomlSettingsWriter(root);
  expect(writer.outdated(settings)).toEqual(settings);
  writer.write(settings);

  expect(read("pyproject.toml")).toBe(`# The Python half of the repository.
[tool.factory]
horizontal = ["acme_config"]

# factory python rules writes root_packages.
[tool.importlinter]
root_packages = ["acme_anomalies", "acme_config", "acme_worker"]
include_external_packages = true

# Each line may only use the lines after it.
[[tool.importlinter.contracts]]
name = "Tiers"
type = "layers"
layers = [
    "acme_worker",
    "acme_anomalies",
    "acme_config",
]
broken_contract_guidance = "An app may use any domain."

[[tool.importlinter.contracts]]
name = "No circles" # siblings
type = "acyclic_siblings"
ancestors = ["acme_anomalies", "acme_config", "acme_worker"]
`);
  expect(read("ruff.toml")).toBe(`line-length = 120

[lint]
select = ["E", "TID251"]

[lint.flake8-tidy-imports]
ban-relative-imports = "all"

# factory python rules writes this list.
[lint.flake8-tidy-imports.banned-api]
"acme_anomalies._adapters.fakes" = {msg = "Fakes are only for tests."}
"acme_config.adapters.fakes" = {msg = "Fakes are only for tests."}

[lint.per-file-ignores]
"*_test.py" = ["TID251"]
`);
  expect(writer.outdated(settings)).toEqual([]);
});

it("writes nothing new the second time", () => {
  const writer = new TomlSettingsWriter(root);
  writer.write(settings);
  const first = [read("pyproject.toml"), read("ruff.toml")];
  writer.write(settings);
  expect([read("pyproject.toml"), read("ruff.toml")]).toEqual(first);
});

it("reports only the settings whose value differs", () => {
  const writer = new TomlSettingsWriter(root);
  writer.write(settings);
  writeFileSync(
    join(root, "pyproject.toml"),
    read("pyproject.toml").replace('"acme_worker",\n', ""),
  );
  expect(writer.outdated(settings)).toEqual([settings[1]]);
});

it("takes a table whose keys are in another order as up to date", () => {
  writeFileSync(
    join(root, "ruff.toml"),
    `[lint.flake8-tidy-imports.banned-api]
"acme_config.adapters.fakes" = { msg = "Fakes are only for tests." }
"acme_anomalies._adapters.fakes" = { msg = "Fakes are only for tests." }
`,
  );
  expect(new TomlSettingsWriter(root).outdated(settings.slice(3))).toEqual([]);
});

it("removes a fake that is gone", () => {
  const writer = new TomlSettingsWriter(root);
  writer.write(settings);
  writer.write([{ ...settings[3], value: {} } as Setting]);
  expect(read("ruff.toml")).toBe(ruff);
});

it("makes the banned-api table in a ruff.toml that has none", () => {
  writeFileSync(join(root, "ruff.toml"), "line-length = 120\n");
  const writer = new TomlSettingsWriter(root);
  writer.write(settings.slice(3));
  expect(read("ruff.toml")).toBe(`line-length = 120

[lint]

[lint.flake8-tidy-imports]

[lint.flake8-tidy-imports.banned-api]
"acme_anomalies._adapters.fakes" = { msg = "Fakes are only for tests." }
"acme_config.adapters.fakes" = { msg = "Fakes are only for tests." }
`);
  expect(writer.outdated(settings.slice(3))).toEqual([]);
});

it("refuses a contract that is not written", () => {
  const missing: Setting = {
    file: "pyproject.toml",
    table: contracts,
    named: "Rings inside a domain",
    key: "containers",
    value: ["acme_config"],
  };
  expect(() => new TomlSettingsWriter(root).outdated([missing])).toThrow(
    'pyproject.toml has no tool.importlinter.contracts entry named "Rings inside a domain"',
  );
});

it("names the file it cannot read", () => {
  rmSync(join(root, "ruff.toml"));
  expect(() =>
    new TomlSettingsWriter(root).outdated(settings.slice(3)),
  ).toThrow("Cannot read ruff.toml");
});

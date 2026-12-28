import { expect, it } from "vitest";
import { FakePackageFinder } from "../adapters/fakes/fake-package-finder.ts";
import { FakeSettingsWriter } from "../adapters/fakes/fake-settings-writer.ts";
import { writeRules } from "./write-rules.ts";

function workspace(): {
  finder: FakePackageFinder;
  writer: FakeSettingsWriter;
  logged: string[];
  run: (check?: boolean) => void;
} {
  const finder = new FakePackageFinder();
  finder.packages = [
    {
      module: "acme_worker",
      folder: "apps/py/worker",
      tier: "app",
      folders: [],
    },
    {
      module: "acme_anomalies",
      folder: "packages/py/anomalies",
      tier: "vertical",
      folders: ["types", "_adapters"],
      fakes: "acme_anomalies._adapters.fakes",
    },
    {
      module: "acme_config",
      folder: "packages/py/config",
      tier: "vertical",
      folders: ["adapters"],
    },
  ];
  finder.horizontal = ["acme_config"];
  const writer = new FakeSettingsWriter();
  const logged: string[] = [];
  return {
    finder,
    writer,
    logged,
    run: (check = false) => {
      writeRules(
        { finder, writer, log: (message) => logged.push(message) },
        { check },
      );
    },
  };
}

const names = [
  "pyproject.toml tool.importlinter.root_packages",
  'pyproject.toml tool.importlinter.contracts["Tiers"].layers',
  'pyproject.toml tool.importlinter.contracts["Rings inside a domain"].containers',
  'pyproject.toml tool.importlinter.contracts["Apps mount entry points"].source_modules',
  'pyproject.toml tool.importlinter.contracts["Apps mount entry points"].forbidden_modules',
  'pyproject.toml tool.importlinter.contracts["No circles"].ancestors',
  "ruff.toml lint.flake8-tidy-imports.banned-api",
];

it("writes Import Linter's lists and Ruff's, with the horizontal domains placed", () => {
  const { writer, logged, run } = workspace();
  run();
  expect(writer.written).toEqual(names);
  expect(logged).toEqual(names.map((name) => `Wrote ${name}`));
  expect(writer.values.get(names[1] ?? "")).toEqual([
    "acme_worker",
    "acme_anomalies",
    "acme_config",
  ]);
  expect(writer.values.get(names[6] ?? "")).toEqual({
    "acme_anomalies._adapters.fakes": { msg: "Fakes are only for tests." },
  });
});

it("writes nothing when every list is up to date", () => {
  const { writer, logged, run } = workspace();
  run();
  writer.written.length = 0;
  logged.length = 0;
  run();
  run(true);
  expect(writer.written).toEqual([]);
  expect(logged).toEqual([]);
});

it("writes only the lists a new package changes", () => {
  const { finder, writer, run } = workspace();
  run();
  writer.written.length = 0;
  finder.packages.push({
    module: "acme_web",
    folder: "apps/py/web",
    tier: "app",
    folders: [],
  });
  run();
  expect(writer.written).toEqual([names[0], names[1], names[3], names[5]]);
});

it("with check, names what is out of date and writes nothing", () => {
  const { writer, run } = workspace();
  expect(() => {
    run(true);
  }).toThrow(
    `The Python rules are out of date:\n${names.map((name) => `  ${name}`).join("\n")}\nRun: factory python rules`,
  );
  expect(writer.written).toEqual([]);
});

it("does nothing in a repository with no Python package", () => {
  const { finder, writer, run } = workspace();
  finder.packages = [];
  finder.horizontal = [];
  run();
  run(true);
  expect(writer.written).toEqual([]);
});

it("refuses a horizontal domain that does not exist before writing", () => {
  const { finder, writer, run } = workspace();
  finder.horizontal = ["acme_queues"];
  expect(() => {
    run();
  }).toThrow("horizontal domains that don't exist: acme_queues");
  expect(writer.written).toEqual([]);
});

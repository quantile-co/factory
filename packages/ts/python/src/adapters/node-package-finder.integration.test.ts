import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { NodePackageFinder } from "./node-package-finder.ts";

let root: string;

function file(path: string, text = ""): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function project(folder: string, name: string): void {
  file(`${folder}/pyproject.toml`, `[project]\nname = "${name}"\n`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-python-finder-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("finds nothing in a repository with no root pyproject.toml", () => {
  project("packages/py/anomalies", "acme-anomalies");
  expect(new NodePackageFinder(root).find()).toEqual({
    packages: [],
    horizontal: [],
  });
});

it("reads each package's module, tier, folders and fakes", () => {
  file(
    "pyproject.toml",
    '[tool.factory]\nhorizontal = ["acme_config"]\n\n[tool.other]\nkey = 1\n',
  );
  project("apps/py/worker", "acme-worker");
  file("apps/py/worker/src/acme_worker/main.py");
  project("packages/py/anomalies", "acme-anomalies");
  file("packages/py/anomalies/src/acme_anomalies/types/latency.py");
  file("packages/py/anomalies/src/acme_anomalies/services/detect.py");
  file("packages/py/anomalies/src/acme_anomalies/_adapters/fakes/fake.py");
  file("packages/py/anomalies/src/acme_anomalies/__pycache__/x.pyc");
  project("packages/py/config", "acme_config");
  file("packages/py/config/src/acme_config/adapters/fakes/fake_env.py");
  // Not a package: no pyproject.toml.
  file("packages/py/notes/README.md");

  expect(new NodePackageFinder(root).find()).toEqual({
    packages: [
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
        folders: ["_adapters", "services", "types"],
        fakes: "acme_anomalies._adapters.fakes",
      },
      {
        module: "acme_config",
        folder: "packages/py/config",
        tier: "vertical",
        folders: ["adapters"],
        fakes: "acme_config.adapters.fakes",
      },
    ],
    horizontal: ["acme_config"],
  });
});

it("has no horizontal domains when the root file lists none", () => {
  file("pyproject.toml", "[tool.uv]\npackage = false\n");
  expect(new NodePackageFinder(root).find()).toEqual({
    packages: [],
    horizontal: [],
  });
});

it("refuses a horizontal list that is not a list of names", () => {
  file("pyproject.toml", '[tool.factory]\nhorizontal = "acme_config"\n');
  expect(() => new NodePackageFinder(root).find()).toThrow(
    "tool.factory.horizontal must be a list of module names",
  );
});

it("refuses a package with no project name", () => {
  file("pyproject.toml", "");
  file("packages/py/anomalies/pyproject.toml", "[tool.uv]\npackage = true\n");
  expect(() => new NodePackageFinder(root).find()).toThrow(
    "packages/py/anomalies/pyproject.toml has no project.name",
  );
});

it("names the file that is not valid TOML", () => {
  file("pyproject.toml", "[tool\n");
  expect(() => new NodePackageFinder(root).find()).toThrow(
    `Cannot read ${join(root, "pyproject.toml")}`,
  );
});

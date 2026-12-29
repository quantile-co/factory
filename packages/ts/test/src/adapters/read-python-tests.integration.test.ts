import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readPythonTests } from "./read-python-tests.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-python-tests-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

it("finds no Python in a repository without a root pyproject.toml", () => {
  write("packages/py/shop/pyproject.toml", "[tool.mutmut]\n");
  expect(readPythonTests(root)).toBeUndefined();
});

it("reads the gates the repository wrote, and the seed's for the rest", () => {
  write(
    "pyproject.toml",
    '[tool.factory.test]\nall-coverage = 55\nunit-mutation = 62.5\nsystem-coverage = "high"\n',
  );
  expect(readPythonTests(root)?.gates).toEqual({
    allCoverage: 55,
    integrationCoverage: 40,
    systemCoverage: 70,
    unitMutation: 62.5,
  });
  write("pyproject.toml", "[tool.uv]\npackage = false\n");
  expect(readPythonTests(root)?.gates).toEqual({
    allCoverage: 70,
    integrationCoverage: 40,
    systemCoverage: 70,
    unitMutation: 80,
  });
});

it("lists the packages set up for mutmut, apps before domains, in order", () => {
  write("pyproject.toml", "");
  write(
    "packages/py/stock/pyproject.toml",
    '[tool.mutmut]\nsource_paths = ["src"]\n',
  );
  write("packages/py/shop/pyproject.toml", "[tool.mutmut]\n");
  write("packages/py/meta/pyproject.toml", '[project]\nname = "meta"\n');
  write("apps/py/worker/pyproject.toml", "[tool.mutmut]\n");
  // Not a package: one folder too deep.
  write("packages/py/shop/tests/data/pyproject.toml", "[tool.mutmut]\n");
  expect(readPythonTests(root)?.mutated).toEqual([
    "apps/py/worker",
    "packages/py/shop",
    "packages/py/stock",
  ]);
});

it("lists the kinds that have Python code of their own, in a package's src", () => {
  write("pyproject.toml", "");
  expect(readPythonTests(root)?.measured).toEqual([]);
  // Tests, fakes and files outside src are not code of a kind.
  write("packages/py/shop/tests/system/jobs/test_restock_job.py", "");
  write("packages/py/shop/src/acme_shop/_adapters/fakes/fake_stock.py", "");
  write("packages/py/shop/jobs/restock_job.py", "");
  write("packages/py/shop/src/acme_shop/services/README.md", "");
  expect(readPythonTests(root)?.measured).toEqual([]);
  write("packages/py/shop/src/acme_shop/services/pricing/round.py", "");
  expect(readPythonTests(root)?.measured).toEqual(["unit", "all"]);
  write("apps/py/worker/src/acme_worker/main.py", "");
  write("packages/py/shop/src/acme_shop/_adapters/disk_stock.py", "");
  expect(readPythonTests(root)?.measured).toEqual([
    "unit",
    "integration",
    "all",
  ]);
  write("packages/py/stock/src/acme_stock/cli/count.py", "");
  expect(readPythonTests(root)?.measured).toEqual([
    "unit",
    "integration",
    "system",
    "all",
  ]);
});

it("counts an app's own code only for all the tests together", () => {
  write("pyproject.toml", "");
  write("apps/py/worker/src/acme_worker/main.py", "");
  expect(readPythonTests(root)?.measured).toEqual(["all"]);
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findUnmutatedKinds } from "./find-unmutated-kinds.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-unmutated-kinds-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, text = ""): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const config = (name: string, mutate: unknown): void => {
  write(name, JSON.stringify({ mutate }));
};

it("finds the kinds whose config file names no file that exists", () => {
  config("stryker.config.json", ["packages/ts/*/src/services/**/*.ts"]);
  config("stryker.integration.config.json", [
    "packages/ts/*/src/adapters/**/*.ts",
  ]);
  config("stryker.system.config.json", ["packages/ts/*/src/jobs/**/*.ts"]);
  config("stryker.all.config.json", ["packages/ts/*/src/**/*.ts"]);
  expect(findUnmutatedKinds(root)).toEqual([
    "unit",
    "integration",
    "system",
    "all",
  ]);
  write("packages/ts/shop/src/services/pricing/round.ts");
  expect(findUnmutatedKinds(root)).toEqual(["integration", "system"]);
  write("packages/ts/shop/src/jobs/restock-job.ts");
  expect(findUnmutatedKinds(root)).toEqual(["integration"]);
});

it("counts no file that a pattern starting with ! leaves out", () => {
  config("stryker.integration.config.json", [
    "packages/ts/*/src/adapters/**/*.ts",
    "!**/*.test.ts",
    "!**/fakes/**",
  ]);
  write("packages/ts/shop/src/adapters/disk-stock.integration.test.ts");
  write("packages/ts/shop/src/adapters/fakes/fake-stock.ts");
  expect(findUnmutatedKinds(root)).toEqual(["integration"]);
  write("packages/ts/shop/src/adapters/disk-stock.ts");
  expect(findUnmutatedKinds(root)).toEqual([]);
});

it("finds the file of a pattern that names the lines to change", () => {
  config("stryker.config.json", ["packages/ts/shop/src/services/add.ts:4-9"]);
  expect(findUnmutatedKinds(root)).toEqual(["unit"]);
  write("packages/ts/shop/src/services/add.ts");
  expect(findUnmutatedKinds(root)).toEqual([]);
  config("stryker.config.json", [
    "packages/ts/shop/src/services/add.ts:4:2-9:7",
  ]);
  expect(findUnmutatedKinds(root)).toEqual([]);
});

it("leaves a kind to Stryker when its config file is missing or has no list", () => {
  expect(findUnmutatedKinds(root)).toEqual([]);
  write("stryker.config.json", JSON.stringify({ testRunner: "vitest" }));
  config("stryker.integration.config.json", "packages/ts/*/src/adapters/*.ts");
  config("stryker.system.config.json", [7]);
  write("stryker.all.config.json", "[]");
  expect(findUnmutatedKinds(root)).toEqual([]);
});

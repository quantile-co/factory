import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findTypeScriptPackages } from "./find-typescript-packages.ts";

let root: string;

function folder(name: string, manifest?: string): void {
  mkdirSync(join(root, "packages/ts", name), { recursive: true });
  if (manifest !== undefined)
    writeFileSync(join(root, "packages/ts", name, "package.json"), manifest);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-packages-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("finds no package in a repository without packages/ts", () => {
  expect(findTypeScriptPackages(root)).toEqual([]);
});

it("lists each folder under the name its package.json gives it", () => {
  folder("traces", '{ "name": "@org/traces" }');
  folder("api-keys", '{ "name": "@org/keys", "version": "1.0.0" }');
  expect(
    findTypeScriptPackages(root).toSorted((one, other) =>
      one.folder.localeCompare(other.folder),
    ),
  ).toEqual([
    { name: "@org/keys", folder: "api-keys" },
    { name: "@org/traces", folder: "traces" },
  ]);
});

it("leaves out a folder without a package.json, one without a name, and a file", () => {
  folder("empty");
  folder("nameless", '{ "version": "1.0.0" }');
  folder("listed", '{ "name": 7 }');
  folder("real", '{ "name": "real" }');
  writeFileSync(join(root, "packages/ts/README.md"), "");
  expect(findTypeScriptPackages(root)).toEqual([
    { name: "real", folder: "real" },
  ]);
});

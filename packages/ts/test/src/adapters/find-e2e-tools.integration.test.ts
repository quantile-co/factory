import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findE2eTools } from "./find-e2e-tools.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "factory-e2e-tools-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("finds no E2E tool in a repository that has set none up", () => {
  expect(findE2eTools(root)).toEqual([]);
});

it("finds Playwright by its config file", () => {
  writeFileSync(join(root, "playwright.config.ts"), "");
  expect(findE2eTools(root)).toEqual(["playwright"]);
});

it("finds a tool Vitest starts by its folder in an app's tests, once the E2E config exists", () => {
  mkdirSync(join(root, "apps/ts/web/tests/schemathesis"), { recursive: true });
  // The folder alone starts nothing.
  expect(findE2eTools(root)).toEqual([]);
  writeFileSync(join(root, "vitest.e2e.config.ts"), "");
  expect(findE2eTools(root)).toEqual(["schemathesis"]);
  mkdirSync(join(root, "apps/ts/admin/tests/bombadil"), { recursive: true });
  writeFileSync(join(root, "playwright.config.ts"), "");
  expect(findE2eTools(root)).toEqual([
    "bombadil",
    "schemathesis",
    "playwright",
  ]);
});

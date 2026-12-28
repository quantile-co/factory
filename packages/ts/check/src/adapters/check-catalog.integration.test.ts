import { readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { checkCatalog, checkNames } from "./check-catalog.ts";

it("lists every check file once, under the file's name", () => {
  const files = readdirSync(new URL("checks", import.meta.url))
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => file.replace(/\.ts$/u, ""));
  expect([...checkNames].sort()).toEqual(files.sort());
  expect(new Set(checkNames).size).toBe(checkCatalog.length);
});

import { expect, it } from "vitest";
import { manifestKey, pushKey, unsignedKey } from "./artifact-key.ts";

it("names a run's unsigned file, a commit's push files and the manifest by the repository's name", () => {
  expect(unsignedKey("quantile-co/factory", "42")).toBe("factory/42");
  expect(pushKey("quantile-co/factory", "a".repeat(40))).toBe(
    `factory/push/${"a".repeat(40)}`,
  );
  expect(manifestKey("quantile-co/quantile.co")).toBe("quantile.co/cache.json");
});

it("refuses a repository, run or commit that could name another key", () => {
  expect(() => manifestKey("quantile-co/a b")).toThrow("Invalid repository");
  expect(() => manifestKey("factory")).toThrow("Invalid repository");
  expect(() => unsignedKey("quantile-co/factory", "42/../7")).toThrow(
    "Invalid run",
  );
  expect(() => pushKey("quantile-co/factory", "main")).toThrow(
    "Invalid commit",
  );
  expect(() => pushKey("quantile-co/factory", "A".repeat(40))).toThrow(
    "Invalid commit",
  );
});

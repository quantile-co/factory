import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { errorKind } from "@quantile-co/factory-utils/errors.ts";
import { expect, it } from "vitest";
import { failWith, listedChecks } from "./check.ts";

const names = ["json", "nixfmt", "shellcheck"];

it("reads the checks a factory.json lists", () => {
  expect([
    ...listedChecks('{ "check": ["shellcheck", "json"] }', names),
  ]).toEqual(["shellcheck", "json"]);
  expect([...listedChecks('{ "check": [] }', names)]).toEqual([]);
  // check-squared belongs to the same file.
  expect([
    ...listedChecks(
      '{ "check": ["nixfmt"], "check-squared": { "protectedPaths": [] } }',
      names,
    ),
  ]).toEqual(["nixfmt"]);
});

it("refuses a missing or malformed factory.json and names what is wrong", () => {
  const problem = (text: string | undefined): string => {
    try {
      listedChecks(text, names);
    } catch (error) {
      expect(errorKind(error)).toBe("invalid");
      return error instanceof Error ? error.message : "";
    }
    return "";
  };
  expect(problem(undefined)).toContain("factory check needs factory.json");
  expect(problem("not json")).toContain("factory.json is not valid JSON");
  expect(problem("[]")).toBe("factory.json must be a JSON object");
  expect(problem("null")).toBe("factory.json must be a JSON object");
  expect(problem('{ "check": "nixfmt" }')).toBe(
    'factory.json needs a "check" list of check names',
  );
  expect(problem("{}")).toBe(
    'factory.json needs a "check" list of check names',
  );
  expect(problem('{ "check": ["nixfmt", 1] }')).toBe(
    'factory.json needs a "check" list of check names',
  );
  // A misspelled key fails rather than running nothing.
  expect(problem('{ "checks": ["nixfmt"] }')).toBe(
    "factory.json has unknown keys checks; expected check, check-squared",
  );
  expect(problem('{ "check": ["nixfmtt", "json", "x"] }')).toBe(
    "factory.json lists unknown checks nixfmtt, x; expected some of json, nixfmt, shellcheck",
  );
});

it("fails with every problem listed, and passes without any", () => {
  failWith("Broken symlinks", []);
  expect(() => {
    failWith("Broken symlinks", ["a", "b"]);
  }).toThrow(new CommandFailure(1, "Broken symlinks:\na\nb"));
});

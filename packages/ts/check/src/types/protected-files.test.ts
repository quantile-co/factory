import { expect, it } from "vitest";
import {
  factoryConfigFile,
  isProtected,
  matchesAny,
  parseProtectedPaths,
} from "./protected-files.ts";

// Factory's own protected paths, from its factory.json.
const factory = [
  "**/package.json",
  ".github/**",
  "nix/**",
  "apps/ts/web/**",
  "**/.oxlintrc*",
  "**/.*ignore",
];

it("protects factory.json everywhere and nothing else until a repository lists it", () => {
  expect(isProtected(factoryConfigFile)).toBe(true);
  expect(isProtected(factoryConfigFile, factory)).toBe(true);
  // Only the root file is the configuration.
  expect(isProtected(`docs/${factoryConfigFile}`)).toBe(false);
  for (const path of [
    "package.json",
    "pnpm-lock.yaml",
    ".github/workflows/check.yaml",
    "nix/oxlint/default.nix",
  ])
    expect(isProtected(path), path).toBe(false);
});

it("protects the paths a repository lists, including dot files and dot directories", () => {
  for (const path of [
    "package.json",
    "apps/ts/web/package.json",
    ".github/workflows/check.yaml",
    "nix/.hidden/default.nix",
    "apps/ts/web/src/app/api/github/route.ts",
    "apps/ts/web/.oxlintrc.json",
    ".semgrepignore",
  ])
    expect(isProtected(path, factory), path).toBe(true);
  for (const path of ["README.md", "src/build.ts", "package.json.bak", "nix"])
    expect(isProtected(path, factory), path).toBe(false);
});

it("leaves a listed path's tests unprotected, but not factory.json", () => {
  for (const path of [
    "nix/oxlint/default.test.ts",
    "apps/ts/web/src/x.spec.tsx",
    "nix/flake/__tests__/fixture.nix",
    "nix/flake/tests/fixture.nix",
  ])
    expect(isProtected(path, factory), path).toBe(false);
  expect(isProtected(factoryConfigFile, ["**/*.test.*"])).toBe(true);
});

it("matches * within one name and ** across directories", () => {
  expect(matchesAny("a/b/c.ts", ["a/*/c.ts"])).toBe(true);
  expect(matchesAny("a/b/d/c.ts", ["a/*/c.ts"])).toBe(false);
  expect(matchesAny("a/b/d/c.ts", ["a/**"])).toBe(true);
  expect(matchesAny("c.ts", ["**/c.ts"])).toBe(true);
  // A dot is a dot, not any character.
  expect(matchesAny("cxts", ["c.ts"])).toBe(false);
  expect(matchesAny("a/b", [])).toBe(false);
});

it("reads check-squared only as an object with exactly a protectedPaths array of strings", () => {
  const file = (squared: string): string =>
    `{ "check": ["json"], "check-squared": ${squared} }`;
  expect(
    parseProtectedPaths(file('{ "protectedPaths": ["apps/web/**"] }')),
  ).toEqual(["apps/web/**"]);
  // A factory.json that only picks checks protects nothing extra.
  expect(parseProtectedPaths('{ "check": ["json"] }')).toEqual([]);
  for (const text of [
    "",
    "not json",
    "null",
    '["apps/web/**"]',
    // The old .github/check-squared.json shape, at the top level.
    '{ "protectedPaths": ["apps/web/**"] }',
    file("{}"),
    file("null"),
    file('{ "protectedPaths": "apps/web/**" }'),
    file('{ "protectedPaths": ["apps/web/**", 1] }'),
    // A misspelled key fails rather than protecting nothing.
    '{ "check": [], "check_squared": { "protectedPaths": [] } }',
    // No key can exempt a file.
    file('{ "protectedPaths": [], "unprotectedPaths": ["nix/**"] }'),
  ])
    expect(parseProtectedPaths(text), text).toBeUndefined();
});

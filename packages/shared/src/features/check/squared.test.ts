import { expect, it } from "vitest";
import {
  type Commit,
  factoryConfigFile,
  evaluate,
  githubActionsBot,
  isCheckSquaredFile,
  parseProtectedPaths,
} from "./squared.ts";

const renovate: Commit = {
  sha: "a",
  author: { ...githubActionsBot },
  committer: { login: "web-flow" },
  commit: { verification: { verified: true } },
};
const marked = new Set(["a"]);
const person: Commit = {
  sha: "b",
  author: { login: "aj-welch", id: 1 },
  committer: { login: "aj-welch" },
  commit: { verification: { verified: true } },
};

// Factory's own additions, from its factory.json.
const factory = [
  "etc/**",
  "apps/web/**",
  "apps/worker/**",
  "packages/shared/**",
];

it("flags dependency, check and workflow files but not tests or ordinary source", () => {
  for (const path of [
    "package.json",
    "apps/web/package.json",
    "pnpm-lock.yaml",
    "flake.lock",
    "biome.json",
    ".semgrep/packs/typescript.yaml",
    ".semgrepignore",
    "packages/shared/tsconfig.json",
    ".husky/pre-push",
    ".github/workflows/check.yaml",
    "nix/biome/default.nix",
    "etc/husky/pre-push",
    "apps/web/src/features/github/server/githubService.ts",
    "packages/shared/src/features/check/squared.ts",
    "apps/worker/src/features/build/index.ts",
    ".github/renovate.json",
    "etc/renovate/renovate.json",
    "nix/.hidden/default.nix",
    "apps/web/.oxlintrc.json",
    ".oxlint/plugin.ts",
    ".amp/plugins/factory.ts",
    factoryConfigFile,
  ])
    expect(isCheckSquaredFile(path, factory), path).toBe(true);
  for (const path of [
    "README.md",
    "src/build.ts",
    "apps/worker/src/features/build/index.test.ts",
    "nix/biome/default.test.ts",
    "apps/web/src/features/github/server/github.test.ts",
    "packages/shared/src/features/check/squared.test.ts",
  ])
    expect(isCheckSquaredFile(path, factory), path).toBe(false);
});

it("gates Factory's own app and rule only where a repository's config lists them", () => {
  // The handbook's Docusaurus site, which once needed an owner for a color.
  for (const path of [
    "apps/web/src/css/custom.css",
    "apps/web/src/theme/DocCard/index.tsx",
    "etc/notes.md",
    "packages/shared/src/features/check/squared.ts",
  ])
    expect(isCheckSquaredFile(path), path).toBe(false);
  expect(
    isCheckSquaredFile("apps/web/docusaurus.config.ts", [
      "apps/web/docusaurus.config.ts",
    ]),
  ).toBe(true);
  // A repository's additions keep the floor's test exclusion.
  expect(isCheckSquaredFile("etc/x.test.ts", factory)).toBe(false);
});

it("reads check-squared only as an object with exactly a protectedPaths array of strings", () => {
  const file = (squared: string) =>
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
    // No key can exempt a file from the floor.
    file('{ "protectedPaths": [], "unprotectedPaths": ["nix/**"] }'),
  ])
    expect(parseProtectedPaths(text), text).toBeUndefined();
});

it("holds every change while the default branch's config is invalid", () => {
  const held = evaluate({
    files: ["README.md"],
    commits: [person],
    marked,
    truncated: false,
    protectedPaths: undefined,
  });
  expect(held.conclusion).toBe("action_required");
  expect(held.summary).toContain(factoryConfigFile);
});

it("needs an owner for the config even in a marked Renovate update", () => {
  expect(
    evaluate({
      files: [factoryConfigFile],
      commits: [renovate],
      marked,
      truncated: false,
      protectedPaths: [],
    }).conclusion,
  ).toBe("action_required");
});

it("passes an ordinary change and holds one that touches a check file", () => {
  expect(
    evaluate({
      files: ["README.md"],
      commits: [person],
      marked,
      truncated: false,
      protectedPaths: [],
    }).conclusion,
  ).toBe("success");
  const held = evaluate({
    files: ["README.md", "pnpm-lock.yaml"],
    commits: [person],
    marked,
    truncated: false,
    protectedPaths: [],
  });
  expect(held.conclusion).toBe("action_required");
  expect(held.summary).toContain("`pnpm-lock.yaml`");
  expect(held.summary).not.toContain("README.md");
});

it("holds a rename that moves a gated file away", () => {
  expect(
    evaluate({
      files: ["docs/old-biome.json", "biome.json"],
      commits: [person],
      marked,
      truncated: false,
      protectedPaths: [],
    }).conclusion,
  ).toBe("action_required");
});

it("passes a marked Renovate update without an owner, except for Renovate's own config", () => {
  const files = ["package.json", "pnpm-lock.yaml"];
  expect(
    evaluate({
      files,
      commits: [renovate, renovate],
      marked,
      truncated: false,
      protectedPaths: [],
    }).conclusion,
  ).toBe("success");
  const own = evaluate({
    files: [...files, ".github/renovate.json"],
    commits: [renovate],
    marked,
    truncated: false,
    protectedPaths: [],
  });
  expect(own.conclusion).toBe("action_required");
  expect(own.summary).toContain("`.github/renovate.json`");
  expect(own.summary).not.toContain("pnpm-lock.yaml");
});

it("does not exempt an unmarked job-token commit or a marked commit GitHub did not sign for the job token", () => {
  const files = ["pnpm-lock.yaml"];
  for (const commits of [
    // Another workflow's job-token commit: the app never marked it.
    [{ ...renovate, sha: "c" }],
    // One person's commit on a Renovate branch.
    [renovate, person],
    // The bot set as author through the API: GitHub leaves it unsigned.
    [{ ...renovate, commit: { verification: { verified: false } } }],
    // A signed commit that names the bot but was committed by someone else.
    [{ ...renovate, committer: { login: "aj-welch" } }],
    // Another account with the bot's login text but a different ID.
    [{ ...renovate, author: { login: githubActionsBot.login, id: 2 } }],
    // No commits listed.
    [],
  ])
    expect(
      evaluate({ files, commits, marked, truncated: false, protectedPaths: [] })
        .conclusion,
    ).toBe("action_required");
});

it("holds a comparison GitHub truncated, even when no listed file is a check file", () => {
  expect(
    evaluate({
      files: ["README.md"],
      commits: [renovate],
      marked,
      truncated: true,
      protectedPaths: [],
    }).conclusion,
  ).toBe("action_required");
});

import { expect, it } from "vitest";
import {
  type Commit,
  evaluate,
  isRewardHackFile,
  renovateBot,
} from "./check.ts";

const renovate: Commit = {
  sha: "a",
  author: { ...renovateBot },
  committer: { login: "web-flow" },
  commit: { verification: { verified: true } },
};
const person: Commit = {
  sha: "b",
  author: { login: "aj-welch", id: 1 },
  committer: { login: "aj-welch" },
  commit: { verification: { verified: true } },
};

it("flags dependency, check and workflow files but not tests or ordinary source", () => {
  for (const path of [
    "package.json",
    "apps/web/package.json",
    "pnpm-lock.yaml",
    "flake.lock",
    "biome.json",
    ".semgrep/packs/typescript.yaml",
    ".semgrepignore",
    "packages/github/tsconfig.json",
    ".husky/pre-push",
    ".github/workflows/check.yaml",
    "nix/biome/default.nix",
    "etc/husky/pre-push",
    "apps/web/src/features/github/server/github.ts",
    "packages/shared/src/check.ts",
    ".github/renovate.json",
    "etc/renovate/renovate.json",
    "nix/.hidden/default.nix",
    "apps/web/.oxlintrc.json",
    ".oxlint/plugin.ts",
    ".amp/plugins/factory.js",
  ])
    expect(isRewardHackFile(path), path).toBe(true);
  for (const path of [
    "README.md",
    "packages/github/src/build.ts",
    "packages/github/src/build.test.ts",
    "nix/biome/default.test.ts",
    "apps/web/src/features/github/server/github.test.ts",
    "packages/shared/src/check.test.ts",
  ])
    expect(isRewardHackFile(path), path).toBe(false);
});

it("passes an ordinary change and holds one that touches a check file", () => {
  expect(
    evaluate({ files: ["README.md"], commits: [person], truncated: false })
      .conclusion,
  ).toBe("success");
  const held = evaluate({
    files: ["README.md", "pnpm-lock.yaml"],
    commits: [person],
    truncated: false,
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
      truncated: false,
    }).conclusion,
  ).toBe("action_required");
});

it("passes a verified Renovate update without an owner, except for Renovate's own config", () => {
  const files = ["package.json", "pnpm-lock.yaml"];
  expect(
    evaluate({ files, commits: [renovate, renovate], truncated: false })
      .conclusion,
  ).toBe("success");
  const own = evaluate({
    files: [...files, ".github/renovate.json"],
    commits: [renovate],
    truncated: false,
  });
  expect(own.conclusion).toBe("action_required");
  expect(own.summary).toContain("`.github/renovate.json`");
  expect(own.summary).not.toContain("pnpm-lock.yaml");
});

it("does not exempt Renovate-looking commits that GitHub did not sign for the bot", () => {
  const files = ["pnpm-lock.yaml"];
  for (const commits of [
    // One person's commit on a Renovate branch.
    [renovate, person],
    // The bot set as author through the API: GitHub leaves it unsigned.
    [{ ...renovate, commit: { verification: { verified: false } } }],
    // A signed commit that names the bot but was committed by someone else.
    [{ ...renovate, committer: { login: "aj-welch" } }],
    // Another account with the bot's login text but a different ID.
    [{ ...renovate, author: { login: renovateBot.login, id: 2 } }],
    // No commits listed.
    [],
  ])
    expect(evaluate({ files, commits, truncated: false }).conclusion).toBe(
      "action_required",
    );
});

it("holds a comparison GitHub truncated, even when no listed file is a check file", () => {
  expect(
    evaluate({ files: ["README.md"], commits: [renovate], truncated: true })
      .conclusion,
  ).toBe("action_required");
});

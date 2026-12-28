import { errorKind } from "@quantile-co/factory-utils/errors.ts";
import { expect, it } from "vitest";
import {
  FakeCommitReader,
  type FakeCommitReaderOptions,
  head,
  jobTokenCommit,
  person,
} from "../adapters/fakes/fake-commit-reader.ts";
import { FakeReporter } from "../adapters/fakes/fake-reporter.ts";
import type { Change, Commit } from "../types/commit.ts";
import { githubActionsBot } from "../types/commit.ts";
import { allowedMark, checkName, renovateMark } from "../types/mark.ts";
import { factoryConfigFile } from "../types/protected-files.ts";
import { allow, decide, evaluate } from "./evaluate.ts";

const renovate: Commit = { ...jobTokenCommit, sha: "a" };
const marked = new Set(["a"]);
// What this repository's factory.json protects.
const protectedPaths = ["**/pnpm-lock.yaml", "**/package.json", ".github/**"];
const change = (overrides: Partial<Change>): Change => ({
  files: ["README.md"],
  commits: [person],
  marked,
  truncated: false,
  protectedPaths,
  ...overrides,
});

it("passes an ordinary change and holds one that touches a protected file", () => {
  expect(decide(change({})).conclusion).toBe("success");
  const held = decide(change({ files: ["README.md", "pnpm-lock.yaml"] }));
  expect(held.conclusion).toBe("action_required");
  expect(held.summary).toContain("`pnpm-lock.yaml`");
  expect(held.summary).not.toContain("README.md");
});

it("protects only factory.json where a repository lists nothing", () => {
  expect(
    decide(
      change({ files: ["pnpm-lock.yaml", "nix/x.nix"], protectedPaths: [] }),
    ).conclusion,
  ).toBe("success");
  expect(
    decide(change({ files: [factoryConfigFile], protectedPaths: [] }))
      .conclusion,
  ).toBe("action_required");
});

it("holds a rename that moves a protected file away", () => {
  // GitHub's comparison lists the path a file was renamed from too.
  expect(
    decide(change({ files: ["docs/old.json", "package.json"] })).conclusion,
  ).toBe("action_required");
});

it("holds every change while the default branch's config is invalid", () => {
  const held = decide(change({ protectedPaths: undefined }));
  expect(held.conclusion).toBe("action_required");
  expect(held.summary).toContain(factoryConfigFile);
});

it("holds a comparison GitHub truncated, even when no listed file is protected", () => {
  expect(
    decide(change({ commits: [renovate], truncated: true })).conclusion,
  ).toBe("action_required");
});

it("passes a marked Renovate update without an owner, except for Renovate's own config and factory.json", () => {
  const files = ["package.json", "pnpm-lock.yaml"];
  expect(
    decide(change({ files, commits: [renovate, renovate] })).conclusion,
  ).toBe("success");
  const own = decide(
    change({ files: [...files, ".github/renovate.json"], commits: [renovate] }),
  );
  expect(own.conclusion).toBe("action_required");
  expect(own.summary).toContain("Renovate changed its own configuration");
  expect(own.summary).toContain("`.github/renovate.json`");
  expect(own.summary).not.toContain("pnpm-lock.yaml");
  expect(
    decide(change({ files: [factoryConfigFile], commits: [renovate] }))
      .conclusion,
  ).toBe("action_required");
});

it("holds Renovate's own config in a repository that protects nothing", () => {
  for (const path of [
    "renovate.json",
    ".github/renovate.json5",
    ".renovaterc.json",
    ".github/workflows/renovate.yaml",
    "nix/renovate/default.nix",
  ])
    expect(
      decide(change({ files: [path], commits: [renovate], protectedPaths: [] }))
        .conclusion,
      path,
    ).toBe("action_required");
});

it("does not exempt an unmarked job-token commit or a marked commit GitHub did not sign for the job token", () => {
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
      decide(change({ files: ["pnpm-lock.yaml"], commits })).conclusion,
    ).toBe("action_required");
});

const config = JSON.stringify({ "check-squared": { protectedPaths } });

function setup(options: FakeCommitReaderOptions = {}): {
  reader: FakeCommitReader;
  reporter: FakeReporter;
} {
  return {
    reader: new FakeCommitReader({ config, ...options }),
    reporter: new FakeReporter(),
  };
}

it("passes a commit whose own All passed, and posts the app's own All", async () => {
  const deps = setup();
  expect(await evaluate(deps, head)).toBe("success");
  expect(deps.reporter.posted).toMatchObject([
    { sha: head, name: checkName, conclusion: "success" },
    { sha: head, name: "All", conclusion: "success", title: "Check passed" },
  ]);
});

it("waits for All without a conclusion, and fails when All fails", async () => {
  const waiting = setup({ ci: "pending" });
  expect(await evaluate(waiting, head)).toBe("in_progress");
  expect(waiting.reporter.posted).toMatchObject([
    { name: checkName, title: "Waiting for All" },
    { name: "All", title: "Waiting for Check" },
  ]);
  for (const run of waiting.reporter.posted)
    expect(run.conclusion).toBeUndefined();

  const failed = setup({ ci: "failed" });
  expect(await evaluate(failed, head)).toBe("failure");
  expect(failed.reporter.posted).toMatchObject([
    { name: checkName, conclusion: "failure" },
    { name: "All", conclusion: "failure" },
  ]);
});

it("holds a commit that touches a protected file and offers Allow, even while All is pending", async () => {
  for (const ci of ["passed", "pending"] as const) {
    const deps = setup({ files: ["pnpm-lock.yaml"], ci });
    expect(await evaluate(deps, head)).toBe("action_required");
    expect(deps.reporter.posted[0]).toMatchObject({
      name: checkName,
      conclusion: "action_required",
      allow: true,
    });
  }
});

it("reads protected paths from the default branch's config, and none without one", async () => {
  const none = setup({ files: ["pnpm-lock.yaml"], config: undefined });
  expect(await evaluate(none, head)).toBe("success");
  const invalid = setup({ config: '{ "check-squared": {} }' });
  expect(await evaluate(invalid, head)).toBe("action_required");
});

it("passes a marked Renovate commit, and not an unmarked job-token commit", async () => {
  const options = { files: ["pnpm-lock.yaml"], commits: [jobTokenCommit] };
  const marked = setup({ ...options, marks: { [head]: [renovateMark] } });
  expect(await evaluate(marked, head)).toBe("success");
  // The head's marks are read once, not again for the comparison.
  expect(
    marked.reader.calls.filter((call) => call.startsWith("marks")),
  ).toEqual([`marks ${head}`]);

  const unmarked = setup(options);
  expect(await evaluate(unmarked, head)).toBe("action_required");
  expect(unmarked.reporter.posted[1]).toMatchObject({
    name: "All",
    conclusion: "success",
  });
});

it("does not look up Renovate marks when a person's commit is in the change", async () => {
  const other = "b".repeat(40);
  const deps = setup({ commits: [{ ...jobTokenCommit, sha: other }, person] });
  await evaluate(deps, head);
  expect(deps.reader.calls).not.toContain(`marks ${other}`);
});

it("keeps an owner's Allow on a later evaluation, but not over a failed All", async () => {
  const marks = { [head]: { [allowedMark]: "Allowed by aj-welch" } };
  const later = setup({ files: ["pnpm-lock.yaml"], marks });
  expect(await evaluate(later, head)).toBe("success");
  expect(later.reporter.posted[0]?.title).toBe("Allowed by aj-welch");

  const forged = setup({ files: ["pnpm-lock.yaml"], marks, ci: "failed" });
  expect(await evaluate(forged, head)).toBe("failure");
});

it("marks a held commit allowed when an organization owner allows it", async () => {
  // The fake never lists the mark just posted, as GitHub often does not.
  const deps = setup({ files: ["pnpm-lock.yaml"] });
  expect(await allow(deps, head, { login: "aj-welch", type: "User" })).toBe(
    "success",
  );
  expect(deps.reporter.posted).toMatchObject([
    { name: allowedMark, sha: head, conclusion: "success" },
    { name: checkName, conclusion: "success", title: "Allowed by aj-welch" },
    { name: "All", conclusion: "success" },
  ]);

  const failed = setup({ files: ["pnpm-lock.yaml"], ci: "failed" });
  expect(await allow(failed, head, { login: "aj-welch", type: "User" })).toBe(
    "failure",
  );
});

it("refuses Allow from anyone who is not an owner, and from a bot", async () => {
  for (const sender of [
    { login: "someone", type: "User" },
    { login: "aj-welch", type: "Bot" },
  ]) {
    const deps = setup({ files: ["pnpm-lock.yaml"] });
    const refused = await allow(deps, head, sender).catch(errorKind);
    expect(refused).toBe("forbidden");
    expect(deps.reporter.posted).toEqual([]);
  }
});

import { errorKind } from "@quantile-co/factory-utils/errors.ts";
import { expect, it } from "vitest";
import { FakeBranchUpdater } from "../adapters/fakes/fake-branch-updater.ts";
import {
  FakeCommitReader,
  type FakeCommitReaderOptions,
  head,
  jobTokenCommit,
  person,
} from "../adapters/fakes/fake-commit-reader.ts";
import { FakeReporter } from "../adapters/fakes/fake-reporter.ts";
import { renovateMark } from "../types/mark.ts";
import { merge } from "./merge.ts";

const config = JSON.stringify({
  "check-squared": { protectedPaths: ["**/pnpm-lock.yaml"] },
});

function setup(
  options: FakeCommitReaderOptions = {},
  moved = false,
): {
  reader: FakeCommitReader;
  reporter: FakeReporter;
  updater: FakeBranchUpdater;
} {
  return {
    reader: new FakeCommitReader({
      files: ["pnpm-lock.yaml"],
      commits: [jobTokenCommit],
      marks: { [head]: [renovateMark] },
      config,
      ...options,
    }),
    reporter: new FakeReporter(),
    updater: new FakeBranchUpdater(moved),
  };
}

it("fast-forwards main to a marked Renovate batch that passes Check squared", async () => {
  const deps = setup();
  expect(await merge(deps, head)).toEqual({ merged: true });
  expect(deps.updater.updates).toEqual([head]);
});

it("leaves main alone unless every new commit is Renovate's and Check squared passes", async () => {
  const other = "b".repeat(40);
  for (const options of [
    // Renovate's job token made it, but the app never marked it. Check
    // squared alone passes a change to ordinary files.
    { files: ["README.md"], marks: {} },
    // A marked Renovate commit on top of someone else's.
    {
      files: ["README.md"],
      commits: [{ ...person, sha: other }, jobTokenCommit],
    },
    // GitHub listed only part of the batch's commits.
    { partialCommits: true },
    // Renovate changed its own configuration, which needs an owner.
    { files: [".github/renovate.json"] },
    { ci: "failed" as const },
    { ci: "pending" as const },
  ]) {
    const deps = setup(options);
    expect(
      await merge(deps, head).catch(errorKind),
      JSON.stringify(options),
    ).toBe("failed");
    expect(deps.updater.updates).toEqual([]);
  }
});

it("refuses a commit that is not in the repository", async () => {
  const deps = setup();
  expect(await merge(deps, "d".repeat(40)).catch(errorKind)).toBe("failed");
  expect(deps.updater.updates).toEqual([]);
});

it("says main moved when the batch is no longer ahead of it, before or during the update", async () => {
  const diverged = setup({ status: "diverged" });
  expect(await merge(diverged, head)).toMatchObject({ merged: false });
  expect(diverged.updater.updates).toEqual([]);
  expect(diverged.reporter.posted).toEqual([]);

  // Main moved between the comparison and the update.
  const moved = setup({}, true);
  expect(await merge(moved, head)).toEqual({
    merged: false,
    reason: `main moved, so ${head} is no longer a fast-forward`,
  });
  expect(moved.updater.updates).toEqual([head]);
});

it("answers a retried merge that already landed without updating main again", async () => {
  const deps = setup({ status: "identical" });
  expect(await merge(deps, head)).toEqual({ merged: true });
  expect(deps.updater.updates).toEqual([]);
});

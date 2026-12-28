import { expect, it } from "vitest";
import {
  isMarkBody,
  isMergeBody,
  maxCommits,
  renovateRepository,
} from "./renovate-contract.ts";

const sha = "c0ffee".padEnd(40, "0");
const workflow =
  "quantile-co/factory/.github/workflows/renovate.yaml@refs/heads/main";
const claims = {
  repository: "quantile-co/factory",
  repository_owner_id: "215202076",
  ref: "refs/heads/main",
  workflow_ref: workflow,
  job_workflow_ref: workflow,
};

it("takes a mark body of at most maxCommits full SHAs", () => {
  expect(isMarkBody({ commits: [] })).toBe(true);
  expect(isMarkBody({ commits: [sha, sha] })).toBe(true);
  expect(
    isMarkBody({ commits: Array.from({ length: maxCommits }, () => sha) }),
  ).toBe(true);
  for (const body of [
    null,
    "commits",
    {},
    { commits: sha },
    { commits: ["c0ffee"] },
    { commits: [sha.toUpperCase()] },
    { commits: [`${sha}0`] },
    { commits: [sha, 1] },
    { commits: Array.from({ length: maxCommits + 1 }, () => sha) },
  ])
    expect(isMarkBody(body), JSON.stringify(body)).toBe(false);
});

it("takes a merge body of one full SHA", () => {
  expect(isMergeBody({ sha })).toBe(true);
  for (const body of [
    null,
    {},
    { sha: "main" },
    { sha: [sha] },
    { commits: [sha] },
  ])
    expect(isMergeBody(body), JSON.stringify(body)).toBe(false);
});

it("names the repository only for renovate.yaml on main of a quantile-co repository", () => {
  expect(renovateRepository(claims)).toBe("quantile-co/factory");
  for (const overrides of [
    { ref: "refs/heads/renovate/batch" },
    { workflow_ref: workflow.replace("main", "renovate/x") },
    { job_workflow_ref: workflow.replace("renovate", "check") },
    // Another organization's repository, by ID or by name.
    { repository_owner_id: "1" },
    {
      repository: "someone/factory",
      workflow_ref: workflow.replace("quantile-co", "someone"),
      job_workflow_ref: workflow.replace("quantile-co", "someone"),
    },
    // Another repository's token naming this repository's workflow.
    { repository: "quantile-co/other" },
    { repository: undefined },
    { repository: 1 },
  ])
    expect(
      renovateRepository({ ...claims, ...overrides }),
      JSON.stringify(overrides),
    ).toBeUndefined();
});

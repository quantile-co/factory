import { githubAppEnv } from "@quantile-co/factory-config/adapters/web-env.ts";
import {
  actionsClaims,
  actionsToken,
  now,
  withActionsKeys,
} from "@quantile-co/factory-github/adapters/fakes/fake-actions-token.ts";
import {
  checkWorkflow,
  env,
  type FakeGitHub,
  github,
  head,
  jobTokenCommit,
  person,
} from "@quantile-co/factory-github/adapters/fakes/fake-github.ts";
import { expect, it } from "vitest";
import { renovateMark } from "../types/mark.ts";
import { audience } from "../types/renovate-contract.ts";
import { renovateMergeRoute } from "./renovate-merge-route.ts";

const configured = githubAppEnv(env);
// The repository protects its lockfile, so only Renovate's mark passes it.
const config = '{ "check-squared": { "protectedPaths": ["pnpm-lock.yaml"] } }';
const workflow =
  "quantile-co/factory/.github/workflows/renovate.yaml@refs/heads/main";
const claims = {
  ...actionsClaims,
  aud: audience,
  repository: "quantile-co/factory",
  repository_owner_id: "215202076",
  ref: "refs/heads/main",
  workflow_ref: workflow,
  job_workflow_ref: workflow,
};

const call = (token: string, body: unknown): Request =>
  new Request("https://example.test/api/renovate/merge", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}` },
  });

type Call = FakeGitHub["calls"][number];

/** A marked Renovate batch on the fake GitHub, and the updates to main. */
function batch(
  options: Parameters<typeof github>[0] = {},
): FakeGitHub & { readonly patches: () => readonly Call[] } {
  const fake = github({
    config,
    files: ["pnpm-lock.yaml"],
    commits: [jobTokenCommit],
    marks: [{ name: renovateMark, sha: head }],
    ...options,
  });
  return {
    ...fake,
    request: withActionsKeys(fake.request),
    patches: () => fake.calls.filter(({ method }) => method === "PATCH"),
  };
}

const merge = async (
  request: Request,
  fetcher: typeof fetch,
): Promise<Response> => renovateMergeRoute(request, configured, fetcher, now);

it("fast-forwards main to a marked Renovate batch that passes Check squared", async () => {
  const { request, patches } = batch();
  const response = await merge(
    call(actionsToken(claims), { sha: head }),
    request,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ merged: head });
  expect(patches()).toEqual([
    {
      method: "PATCH",
      path: "/repos/quantile-co/factory/git/refs/heads/main",
      body: { sha: head, force: false },
    },
  ]);
});

it("leaves main alone unless every new commit is Renovate's and Check squared passes", async () => {
  const other = "b".repeat(40);
  for (const [status, options] of [
    // Renovate's job token made it, but the app never marked it. Check
    // squared alone passes a change to ordinary files.
    [422, { files: ["README.md"], marks: [] }],
    // A marked Renovate commit on top of someone else's.
    [
      422,
      {
        files: ["README.md"],
        commits: [{ ...person, sha: other }, jobTokenCommit],
      },
    ],
    // Renovate changed its own configuration, which needs an owner.
    [422, { files: [".github/renovate.json"] }],
    [422, { runs: [checkWorkflow("failure")] }],
    [409, { compared: "diverged" as const }],
    // Main moved between the comparison and the update.
    [409, { moved: true }],
  ] as const) {
    const { request, patches } = batch(options);
    const response = await merge(
      call(actionsToken(claims), { sha: head }),
      request,
    );
    expect(response.status, JSON.stringify(options)).toBe(status);
    expect(patches().length).toBe("moved" in options ? 1 : 0);
  }
});

it("answers a retried merge that already landed without updating main again", async () => {
  const { request, patches } = batch({ compared: "identical" });
  const response = await merge(
    call(actionsToken(claims), { sha: head }),
    request,
  );
  expect(response.status).toBe(200);
  expect(patches()).toEqual([]);
});

it("refuses a token from a workflow on the batch branch before reading the body", async () => {
  const { calls, request } = batch();
  const response = await merge(
    call(actionsToken({ ...claims, ref: "refs/heads/renovate/batch" }), {
      sha: head,
    }),
    request,
  );
  expect(response.status).toBe(403);
  expect(calls).toEqual([]);
});

it("rejects a malformed body", async () => {
  for (const body of [{}, { sha: "c0ffee" }, { commits: [head] }]) {
    const { request, patches } = batch();
    const response = await merge(call(actionsToken(claims), body), request);
    expect(response.status).toBe(400);
    expect(patches()).toEqual([]);
  }
});

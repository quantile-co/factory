import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import {
  env,
  github,
  head,
  jobTokenCommit,
  person,
} from "@/__tests__/fixtures/github.ts";
import {
  checkName,
  formerCheckName,
  renovateMark,
} from "@/features/github/server/github.ts";
import {
  audience,
  markRenovateCommits,
} from "@/features/renovate/server/renovate.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwks = {
  keys: [{ ...publicKey.export({ format: "jwk" }), kid: "actions-1" }],
};
const now = 1_800_000_000;
const workflow =
  "quantile-co/factory/.github/workflows/renovate.yaml@refs/heads/main";
const claims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: audience,
  exp: now + 300,
  nbf: now - 10,
  repository: "quantile-co/factory",
  repository_owner_id: "215202076",
  ref: "refs/heads/main",
  workflow_ref: workflow,
  job_workflow_ref: workflow,
};

function oidc(overrides: object = {}, key = privateKey) {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", kid: "actions-1" })}.${encode({ ...claims, ...overrides })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), key).toString("base64url")}`;
}

const call = (token: string | undefined, body: unknown) =>
  new Request("https://example.test/api/renovate", {
    method: "POST",
    body: JSON.stringify(body),
    headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
  });

/** The fake GitHub API plus GitHub Actions' JWKS. */
function api(options: Parameters<typeof github>[0] = {}) {
  const fake = github(options);
  const request: typeof fetch = async (input, init) =>
    (input instanceof Request ? input.url : input.toString()) ===
    "https://token.actions.githubusercontent.com/.well-known/jwks"
      ? Response.json(jwks)
      : fake.request(input, init);
  return { ...fake, request };
}

it("marks Renovate's job-token commits and passes them through Check squared", async () => {
  const { request, check } = api({
    files: ["pnpm-lock.yaml"],
    commits: [jobTokenCommit],
  });
  const response = await markRenovateCommits(
    call(oidc(), { commits: [head] }),
    env,
    request,
    now,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ marked: [head], rejected: [] });
  expect(check()).toMatchObject([
    { name: renovateMark, head_sha: head, conclusion: "success" },
    { name: checkName, head_sha: head, conclusion: "success" },
    { name: formerCheckName, head_sha: head, conclusion: "success" },
  ]);
});

it("refuses a token from any other workflow, branch, organization or audience before reading the body", async () => {
  for (const [status, overrides] of [
    [403, { workflow_ref: workflow.replace("main", "renovate/x") }],
    [403, { job_workflow_ref: workflow.replace("renovate", "check") }],
    [403, { ref: "refs/heads/renovate/x" }],
    [403, { repository_owner_id: "1" }],
    [
      403,
      {
        repository: "quantile-co/other",
        workflow_ref: workflow,
        job_workflow_ref: workflow,
      },
    ],
    [401, { aud: "https://github.com/quantile-co" }],
    [401, { exp: now - 1 }],
    [401, { iss: "https://example.test" }],
  ] as const) {
    const { calls, request } = api({ commits: [jobTokenCommit] });
    const response = await markRenovateCommits(
      call(oidc(overrides), { commits: [head] }),
      env,
      request,
      now,
    );
    expect(response.status, JSON.stringify(overrides)).toBe(status);
    expect(calls).toEqual([]);
  }
});

it("refuses a missing token or one signed by another key", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const token of [undefined, "not.a.jwt", oidc({}, other)]) {
    const { calls, request } = api();
    const response = await markRenovateCommits(
      call(token, { commits: [head] }),
      env,
      request,
      now,
    );
    expect(response.status).toBe(401);
    expect(calls).toEqual([]);
  }
});

it("rejects a commit that is not a verified job-token commit, and still marks the rest", async () => {
  const other = "b".repeat(40);
  const missing = "d".repeat(40);
  const { request, check } = api({
    commits: [jobTokenCommit, { ...person, sha: other }],
  });
  const response = await markRenovateCommits(
    call(oidc(), { commits: [head, other, missing] }),
    env,
    request,
    now,
  );
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({
    marked: [head],
    rejected: [other, missing],
  });
  expect(check().filter(({ name }) => name === renovateMark)).toMatchObject([
    { head_sha: head },
  ]);
});

it("rejects a malformed body", async () => {
  for (const body of [
    {},
    { commits: ["c0ffee"] },
    { commits: Array.from({ length: 101 }, () => head) },
  ]) {
    const response = await markRenovateCommits(
      call(oidc(), body),
      env,
      api().request,
      now,
    );
    expect(response.status).toBe(400);
  }
});

import { generateKeyPairSync, sign } from "node:crypto";
import { audience } from "@quantile-co/factory-shared/features/renovate/types";
import { expect, it } from "vitest";
import {
  checkWorkflow,
  env,
  github,
  head,
  jobTokenCommit,
  person,
} from "@/__tests__/fixtures/github.ts";
import {
  checkName,
  renovateMark,
} from "@/features/github/server/githubService.ts";
import {
  markRenovateCommits,
  mergeRenovateBatch,
} from "@/features/renovate/server/renovateHandler.ts";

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
    { name: "All", head_sha: head, conclusion: "success" },
  ]);
});

it("refuses a token from any other workflow, branch, organization or audience before reading the body", async () => {
  for (const [route, status, overrides] of [
    [mergeRenovateBatch, 403, { ref: "refs/heads/renovate/batch" }],
    [
      markRenovateCommits,
      403,
      { workflow_ref: workflow.replace("main", "renovate/x") },
    ],
    [
      markRenovateCommits,
      403,
      { job_workflow_ref: workflow.replace("renovate", "check") },
    ],
    [markRenovateCommits, 403, { ref: "refs/heads/renovate/x" }],
    [markRenovateCommits, 403, { repository_owner_id: "1" }],
    [
      markRenovateCommits,
      403,
      {
        repository: "quantile-co/other",
        workflow_ref: workflow,
        job_workflow_ref: workflow,
      },
    ],
    [markRenovateCommits, 401, { aud: "https://github.com/quantile-co" }],
    [markRenovateCommits, 401, { exp: now - 1 }],
    [markRenovateCommits, 401, { iss: "https://example.test" }],
  ] as const) {
    const { calls, request } = api({ commits: [jobTokenCommit] });
    const response = await route(
      call(oidc(overrides), { commits: [head], sha: head }),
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
    files: ["pnpm-lock.yaml"],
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

it("marks only commits that change nothing but dependency files", async () => {
  for (const [files, marked] of [
    [["package.json", "apps/web/package.json", "pnpm-lock.yaml"], true],
    [["pnpm-workspace.yaml", "flake.lock"], true],
    [["pnpm-lock.yaml", "apps/worker/src/steps/sign.ts"], false],
    [["nix/github/workflows/default.nix"], false],
    [["package.json.bak"], false],
    [[], false],
  ] as const) {
    const { request, check } = api({ files, commits: [jobTokenCommit] });
    const response = await markRenovateCommits(
      call(oidc(), { commits: [head] }),
      env,
      request,
      now,
    );
    expect(response.status, files.join()).toBe(marked ? 200 : 422);
    expect(
      check().some(({ name }) => name === renovateMark),
      files.join(),
    ).toBe(marked);
  }
});

it("rejects a commit that renames another file into a dependency file", async () => {
  const fake = github({ commits: [jobTokenCommit] });
  const request: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === "https://token.actions.githubusercontent.com/.well-known/jwks")
      return Response.json(jwks);
    if (new URL(url).pathname.endsWith(`/commits/${head}`))
      return Response.json({
        ...jobTokenCommit,
        files: [{ filename: "package.json", previous_filename: "build.sh" }],
      });
    return fake.request(input, init);
  };
  const response = await markRenovateCommits(
    call(oidc(), { commits: [head] }),
    env,
    request,
    now,
  );
  expect(response.status).toBe(422);
  expect(fake.check()).toEqual([]);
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

const merge = (options: Parameters<typeof github>[0] = {}) => {
  const fake = api({
    files: ["pnpm-lock.yaml"],
    commits: [jobTokenCommit],
    marks: [{ name: renovateMark, sha: head }],
    ...options,
  });
  const patches = () => fake.calls.filter(({ method }) => method === "PATCH");
  return { ...fake, patches };
};

it("fast-forwards main to a marked Renovate batch that passes Check squared", async () => {
  const { request, patches } = merge();
  const response = await mergeRenovateBatch(
    call(oidc(), { sha: head }),
    env,
    request,
    now,
  );
  expect(response.status).toBe(200);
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
    const { request, patches } = merge(options);
    const response = await mergeRenovateBatch(
      call(oidc(), { sha: head }),
      env,
      request,
      now,
    );
    expect(response.status, JSON.stringify(options)).toBe(status);
    expect(patches().length).toBe("moved" in options ? 1 : 0);
  }
});

it("answers a retried merge that already landed without updating main again", async () => {
  const { request, patches } = merge({ compared: "identical" });
  const response = await mergeRenovateBatch(
    call(oidc(), { sha: head }),
    env,
    request,
    now,
  );
  expect(response.status).toBe(200);
  expect(patches()).toEqual([]);
});

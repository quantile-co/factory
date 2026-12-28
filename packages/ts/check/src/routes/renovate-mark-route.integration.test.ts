import { githubAppEnv } from "@quantile-co/factory-config/adapters/web-env.ts";
import {
  actionsClaims,
  actionsToken,
  now,
  otherKey,
  withActionsKeys,
} from "@quantile-co/factory-github/adapters/fakes/fake-actions-token.ts";
import {
  env,
  type FakeGitHub,
  github,
  head,
  jobTokenCommit,
  person,
} from "@quantile-co/factory-github/adapters/fakes/fake-github.ts";
import {
  serve,
  startTraceCollector,
  tracedFetch,
} from "@quantile-co/factory-telemetry/adapters/fakes/fake-trace-collector.ts";
import { expect, it, vi } from "vitest";
import { checkName, renovateMark } from "../types/mark.ts";
import { audience } from "../types/renovate-contract.ts";
import { renovateMarkRoute } from "./renovate-mark-route.ts";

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

const call = (token: string | undefined, body: unknown): Request =>
  new Request("https://example.test/api/renovate", {
    method: "POST",
    body: JSON.stringify(body),
    headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
  });

/** The fake GitHub API plus GitHub Actions' published keys. */
function api(options: Parameters<typeof github>[0] = {}): FakeGitHub {
  const fake = github({ config, ...options });
  return { ...fake, request: withActionsKeys(fake.request) };
}

const mark = async (
  request: Request,
  fetcher: typeof fetch,
): Promise<Response> => renovateMarkRoute(request, configured, fetcher, now);

it("marks Renovate's job-token commits and passes them through Check squared", async () => {
  const { request, check } = api({
    files: ["pnpm-lock.yaml"],
    commits: [jobTokenCommit],
  });
  const response = await mark(
    call(actionsToken(claims), { commits: [head] }),
    request,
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
  for (const [status, overrides] of [
    [403, { workflow_ref: workflow.replace("main", "renovate/x") }],
    [403, { job_workflow_ref: workflow.replace("renovate", "check") }],
    [403, { ref: "refs/heads/renovate/x" }],
    [403, { repository_owner_id: "1" }],
    [403, { repository: "quantile-co/other" }],
    [401, { aud: "https://github.com/quantile-co" }],
    [401, { exp: now - 1 }],
    [401, { iss: "https://example.test" }],
  ] as const) {
    const { calls, request } = api({ commits: [jobTokenCommit] });
    const response = await mark(
      call(actionsToken({ ...claims, ...overrides }), { commits: [head] }),
      request,
    );
    expect(response.status, JSON.stringify(overrides)).toBe(status);
    expect(calls).toEqual([]);
  }
});

it("refuses a missing token or one signed by another key", async () => {
  for (const token of [
    undefined,
    "not.a.jwt",
    actionsToken(claims, otherKey()),
  ]) {
    const { calls, request } = api();
    const response = await mark(call(token, { commits: [head] }), request);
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
  const response = await mark(
    call(actionsToken(claims), { commits: [head, other, missing] }),
    request,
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
    [["package.json", "apps/ts/web/package.json", "pnpm-lock.yaml"], true],
    [["pnpm-workspace.yaml", "flake.lock"], true],
    [["pnpm-lock.yaml", "packages/ts/caches/src/services/sign.ts"], false],
    [["nix/github/workflows/default.nix"], false],
    [["package.json.bak"], false],
    [[], false],
  ] as const) {
    const { request, check } = api({ files, commits: [jobTokenCommit] });
    const response = await mark(
      call(actionsToken(claims), { commits: [head] }),
      request,
    );
    expect(response.status, files.join()).toBe(marked ? 200 : 422);
    expect(
      check().some(({ name }) => name === renovateMark),
      files.join(),
    ).toBe(marked);
  }
});

it("rejects a commit that renames another file into a dependency file", async () => {
  const fake = api({ commits: [jobTokenCommit] });
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return url.pathname.endsWith(`/commits/${head}`)
      ? Response.json({
          ...jobTokenCommit,
          files: [{ filename: "package.json", previous_filename: "build.sh" }],
        })
      : fake.request(input, init);
  };
  const response = await mark(
    call(actionsToken(claims), { commits: [head] }),
    request,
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
    const response = await mark(
      call(actionsToken(claims), body),
      api().request,
    );
    expect(response.status).toBe(400);
  }
});

it("marks nothing, and asks GitHub nothing, for an empty list", async () => {
  const { calls, request } = api();
  const response = await mark(
    call(actionsToken(claims), { commits: [] }),
    request,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ marked: [], rejected: [] });
  expect(calls).toEqual([]);
});

it("answers 500 when the app is not configured", async () => {
  const response = await renovateMarkRoute(
    call(actionsToken(claims), { commits: [head] }),
    githubAppEnv({}),
    api().request,
    now,
  );
  expect(response.status).toBe(500);
});

it("exports the route's spans without the OIDC token, keys or the body", async () => {
  const collector = await startTraceCollector();
  try {
    const { request } = api({
      files: ["flake.lock"],
      commits: [jobTokenCommit],
    });
    const token = actionsToken(claims);
    const probed = new Request(
      "https://factory.example.test/api/renovate?probe=secret-query-value",
      {
        method: "POST",
        body: JSON.stringify({ commits: [head], note: "secret-route-body" }),
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const response = await serve(probed, async () =>
      mark(probed, tracedFetch(request)),
    );
    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(collector.names().at(-1)).toBe("POST /api/renovate");
    });
    expect(collector.authenticated()).toBe(true);
    expect(collector.names()[0]).toBe(
      "fetch GET https://token.actions.githubusercontent.com/.well-known/jwks",
    );
    for (const secret of [
      env.QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY.split("\n")[1] ?? "",
      "ghs_factory",
      "secret-ingestion-key",
      "secret-query-value",
      "secret-route-body",
      token.split(".")[2] ?? "",
      "per_page",
    ])
      expect(collector.text()).not.toContain(secret.toLowerCase());
  } finally {
    await collector.stop();
  }
});

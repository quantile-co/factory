import { createHmac, generateKeyPairSync } from "node:crypto";
import { renovateBot } from "@quantile-co/factory-shared/check";
import { expect, it } from "vitest";
import { checkName, githubWebhook } from "@/features/github/server/github.ts";

const env = {
  QUANTILE_FACTORY_GITHUB_APP_ID: "4242",
  QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
    modulusLength: 2048,
  })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET: "webhook-secret",
};
const repository = {
  name: "factory",
  full_name: "quantile-co/factory",
  default_branch: "main",
  owner: { login: "quantile-co" },
};
const head = "c0ffee";

function delivery(
  event: string,
  payload: object,
  secret = env.QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET,
) {
  const body = JSON.stringify({
    installation: { id: 9 },
    repository,
    sender: { login: "aj-welch", type: "User" },
    ...payload,
  });
  return new Request("https://example.test/api/github", {
    method: "POST",
    body,
    headers: {
      "X-GitHub-Event": event,
      "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
  });
}

function github({
  files = ["pnpm-lock.yaml"],
  commits = [
    {
      sha: head,
      author: { login: "aj-welch", id: 1 },
      committer: { login: "aj-welch" },
      commit: { verification: { verified: true } },
    },
  ],
  role = "admin",
} = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname.endsWith("/access_tokens"))
      return Response.json(
        { token: "ghs_factory", expires_at: "2030-01-01T00:00:00Z" },
        { status: 201 },
      );
    if (url.pathname.includes("/compare/"))
      return Response.json({
        files: files.map((filename) => ({ filename })),
        commits,
        total_commits: commits.length,
      });
    if (url.pathname.includes("/memberships/"))
      return role === "none"
        ? new Response("", { status: 404 })
        : Response.json({ role, state: "active" });
    return Response.json({}, { status: method === "POST" ? 201 : 200 });
  };
  return { calls, request };
}

it("holds the Reward hack check for an owner when a pushed commit touches a file that could game the checks", async () => {
  const { calls, request } = github();
  const response = await githubWebhook(
    delivery("check_suite", {
      action: "requested",
      check_suite: { head_sha: head },
    }),
    env,
    request,
  );

  expect(response.status).toBe(200);
  expect(calls[0]).toMatchObject({
    method: "POST",
    path: "/app/installations/9/access_tokens",
    body: { repositories: ["factory"] },
  });
  expect(calls[1].path).toBe(
    `/repos/quantile-co/factory/compare/main...${head}`,
  );
  expect(calls[2]).toMatchObject({
    method: "POST",
    path: "/repos/quantile-co/factory/check-runs",
    body: {
      name: checkName,
      head_sha: head,
      conclusion: "action_required",
      actions: [{ identifier: "allow" }],
    },
  });
});

it("passes a verified Renovate commit without an owner", async () => {
  const { calls, request } = github({
    commits: [
      {
        sha: head,
        author: { ...renovateBot },
        committer: { login: "web-flow" },
        commit: { verification: { verified: true } },
      },
    ],
  });
  await githubWebhook(
    delivery("check_suite", {
      action: "requested",
      check_suite: { head_sha: head },
    }),
    env,
    request,
  );
  expect(calls.at(-1)?.body).toMatchObject({
    name: checkName,
    conclusion: "success",
  });
});

it("passes a held check when an organization owner clicks Allow", async () => {
  const { calls, request } = github();
  const response = await githubWebhook(
    delivery("check_run", {
      action: "requested_action",
      requested_action: { identifier: "allow" },
      check_run: { id: 55, head_sha: head, app: { id: 4242 } },
    }),
    env,
    request,
  );
  expect(response.status).toBe(200);
  expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "POST /app/installations/9/access_tokens",
    "GET /orgs/quantile-co/memberships/aj-welch",
    "PATCH /repos/quantile-co/factory/check-runs/55",
  ]);
  expect(calls[2].body).toMatchObject({ conclusion: "success" });
});

it("refuses Allow from a member who is not an owner, or from a non-member", async () => {
  for (const role of ["member", "none"]) {
    const { calls, request } = github({ role });
    const response = await githubWebhook(
      delivery("check_run", {
        action: "requested_action",
        requested_action: { identifier: "allow" },
        check_run: { id: 55, head_sha: head, app: { id: 4242 } },
      }),
      env,
      request,
    );
    expect(response.status).toBe(403);
    expect(calls.some(({ method }) => method === "PATCH")).toBe(false);
  }
});

it("ignores another app's check runs and unsigned or wrongly signed deliveries", async () => {
  const { calls, request } = github();
  const foreign = await githubWebhook(
    delivery("check_run", {
      action: "requested_action",
      requested_action: { identifier: "allow" },
      check_run: { id: 55, head_sha: head, app: { id: 1 } },
    }),
    env,
    request,
  );
  expect(foreign.status).toBe(202);
  const forged = await githubWebhook(
    delivery(
      "check_suite",
      { action: "requested", check_suite: { head_sha: head } },
      "other-secret",
    ),
    env,
    request,
  );
  expect(forged.status).toBe(401);
  expect(calls).toEqual([]);
});

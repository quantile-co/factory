import { webhookEnv } from "@quantile-co/factory-config/adapters/web-env.ts";
import {
  checkWorkflow,
  delivery,
  env,
  github,
  head,
  jobTokenCommit,
} from "@quantile-co/factory-github/adapters/fakes/fake-github.ts";
import {
  serve,
  startTraceCollector,
  tracedFetch,
} from "@quantile-co/factory-telemetry/adapters/fakes/fake-trace-collector.ts";
import { expect, it, vi } from "vitest";
import { allowedMark, checkName, renovateMark } from "../types/mark.ts";
import { githubRoute } from "./github-route.ts";

const configured = webhookEnv(env);
// The floor is gone, so a repository protects its own lockfile.
const config = '{ "check-squared": { "protectedPaths": ["pnpm-lock.yaml"] } }';

const pushed = (): Request =>
  delivery("check_suite", {
    action: "requested",
    check_suite: { head_sha: head },
  });

const webhook = async (
  request: Request,
  fetcher: typeof fetch,
): Promise<Response> => githubRoute(request, configured, fetcher);

it("passes a commit whose own check.yaml All job passed, and posts the app's own All", async () => {
  const { request, check } = github();
  const response = await webhook(pushed(), request);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("success\n");
  expect(check()).toMatchObject([
    { name: checkName, head_sha: head, conclusion: "success" },
    { name: "All", head_sha: head, conclusion: "success" },
  ]);
});

it("fails a commit that a commit status named All would otherwise pass", async () => {
  // A workflow on another branch posted All with its job token; no check.yaml
  // run on this commit exists.
  for (const runs of [[], [checkWorkflow()]]) {
    const { request, check } = github({
      runs,
      statuses: [{ context: "All" }],
    });
    await webhook(pushed(), request);
    expect(check()).toMatchObject([
      { name: checkName, conclusion: "failure" },
      { name: "All", conclusion: "failure" },
    ]);
  }
});

it("does not count an All job from another workflow or another commit's run", async () => {
  for (const run of [
    checkWorkflow("success", { path: ".github/workflows/forged.yaml" }),
    checkWorkflow("success", { head_sha: "f".repeat(40) }),
  ]) {
    const { request, check } = github({ runs: [run] });
    await webhook(pushed(), request);
    expect(check()).toMatchObject([
      { name: checkName, status: "in_progress" },
      { name: "All", status: "in_progress" },
    ]);
    for (const posted of check())
      expect(posted).not.toHaveProperty("conclusion");
  }
});

it("waits for All, fails when it fails, and re-evaluates when it completes or a status named All appears", async () => {
  const waiting = github({ runs: [checkWorkflow(null)] });
  await webhook(pushed(), waiting.request);
  expect(waiting.check()[0]).toMatchObject({ status: "in_progress" });

  const failed = github({ runs: [checkWorkflow("failure")] });
  await webhook(pushed(), failed.request);
  expect(failed.check()).toMatchObject([
    { name: checkName, conclusion: "failure" },
    { name: "All", conclusion: "failure" },
  ]);

  const completed = github();
  await webhook(
    delivery("check_run", {
      action: "completed",
      check_run: { id: 1, name: "All", head_sha: head, app: { id: 15368 } },
    }),
    completed.request,
  );
  expect(completed.check()).toMatchObject([
    { name: checkName, conclusion: "success" },
    { name: "All", conclusion: "success" },
  ]);

  // The app's own All finishing does not evaluate again.
  const own = github();
  const ownAll = await webhook(
    delivery("check_run", {
      action: "completed",
      check_run: { id: 2, name: "All", head_sha: head, app: { id: 4242 } },
    }),
    own.request,
  );
  expect(ownAll.status).toBe(202);
  expect(own.calls).toEqual([]);

  const forged = github({ statuses: [{ context: "All" }] });
  await webhook(
    delivery("status", { sha: head, context: "All", state: "success" }),
    forged.request,
  );
  expect(forged.check()[0]).toMatchObject({ conclusion: "failure" });

  const other = github();
  const ignored = await webhook(
    delivery("check_run", {
      action: "completed",
      check_run: { id: 1, name: "Test", head_sha: head, app: { id: 15368 } },
    }),
    other.request,
  );
  expect(ignored.status).toBe(202);
  expect(other.calls).toEqual([]);
});

it("holds a pushed commit that touches a protected file for an owner", async () => {
  const { calls, request, check } = github({
    files: ["pnpm-lock.yaml"],
    config,
  });
  const response = await webhook(pushed(), request);

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("action_required\n");
  expect(calls[0]).toMatchObject({
    method: "POST",
    path: "/app/installations/9/access_tokens",
    body: { repositories: ["factory"] },
  });
  expect(check()[0]).toMatchObject({
    name: checkName,
    conclusion: "action_required",
    details_url: `https://github.com/quantile-co/factory/compare/main...${head}`,
    actions: [{ identifier: "allow" }],
  });
});

it("protects only factory.json in a repository that lists no paths", async () => {
  const lockfile = github({ files: ["pnpm-lock.yaml"] });
  await webhook(pushed(), lockfile.request);
  expect(lockfile.check()[0]).toMatchObject({ conclusion: "success" });

  const own = github({ files: ["factory.json"] });
  await webhook(pushed(), own.request);
  expect(own.check()[0]).toMatchObject({ conclusion: "action_required" });
});

it("protects the default branch's configured paths, so a change cannot unprotect what it edits", async () => {
  // The default branch protects the site, so this change, which also empties
  // the config, is held, and the prompt lists both files.
  const { request, check } = github({
    files: ["factory.json", "apps/ts/web/app/page.tsx"],
    config: '{ "check-squared": { "protectedPaths": ["apps/ts/web/**"] } }',
  });
  await webhook(pushed(), request);
  expect(check()[0]).toMatchObject({ conclusion: "action_required" });
  expect(check()[0]?.output?.summary).toContain("`apps/ts/web/app/page.tsx`");
  expect(check()[0]?.output?.summary).toContain("`factory.json`");
});

it("holds every change while the default branch's config is invalid", async () => {
  const { request, check } = github({
    config: '{ "check-squared": { "protectedPaths": "apps/ts/web/**" } }',
  });
  await webhook(pushed(), request);
  expect(check()[0]).toMatchObject({ conclusion: "action_required" });
});

it("passes a marked Renovate commit without an owner, and not an unmarked job-token commit", async () => {
  const marked = github({
    files: ["pnpm-lock.yaml"],
    config,
    commits: [jobTokenCommit],
    marks: [{ name: renovateMark, sha: head }],
  });
  await webhook(pushed(), marked.request);
  expect(marked.check()[0]).toMatchObject({ conclusion: "success" });

  const unmarked = github({
    files: ["pnpm-lock.yaml"],
    config,
    commits: [jobTokenCommit],
  });
  await webhook(pushed(), unmarked.request);
  expect(unmarked.check()).toMatchObject([
    { name: checkName, conclusion: "action_required" },
    { name: "All", conclusion: "success" },
  ]);
});

const allow = (): Request =>
  delivery("check_run", {
    action: "requested_action",
    requested_action: { identifier: "allow" },
    check_run: { id: 55, name: checkName, head_sha: head, app: { id: 4242 } },
  });

it("marks a held commit allowed when an organization owner clicks Allow, and keeps it allowed", async () => {
  // GitHub often lists a commit's check runs without the mark just posted.
  const { calls, request, check } = github({
    files: ["pnpm-lock.yaml"],
    config,
    lagging: true,
  });
  const response = await webhook(allow(), request);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("Allowed\n");
  expect(calls[1]?.path).toBe("/orgs/quantile-co/memberships/aj-welch");
  expect(check()).toMatchObject([
    { name: allowedMark, head_sha: head, conclusion: "success" },
    { name: checkName, conclusion: "success" },
    { name: "All", conclusion: "success" },
  ]);
  expect(check()[1]).toMatchObject({
    output: { title: "Allowed by aj-welch" },
  });

  // A later All re-evaluation keeps the owner's Allow.
  const later = github({
    files: ["pnpm-lock.yaml"],
    config,
    marks: [{ name: allowedMark, sha: head, title: "Allowed by aj-welch" }],
  });
  await webhook(pushed(), later.request);
  expect(later.check()[0]).toMatchObject({ conclusion: "success" });

  // An owner's Allow does not override a forged All.
  const forged = github({
    files: ["pnpm-lock.yaml"],
    config,
    statuses: [{ context: "All" }],
    marks: [{ name: allowedMark, sha: head, title: "Allowed by aj-welch" }],
  });
  await webhook(pushed(), forged.request);
  expect(forged.check()[0]).toMatchObject({ conclusion: "failure" });

  // Nor does the Allow click itself.
  const clicked = github({
    files: ["pnpm-lock.yaml"],
    config,
    statuses: [{ context: "All" }],
  });
  await webhook(allow(), clicked.request);
  expect(clicked.check()[1]).toMatchObject({ conclusion: "failure" });
});

it("refuses Allow from a member who is not an owner, from a non-member, or from a bot", async () => {
  for (const role of ["member", "none"]) {
    const { request, check } = github({ role });
    const response = await webhook(allow(), request);
    expect(response.status).toBe(403);
    expect(check()).toEqual([]);
  }
  const { request, check } = github();
  const bot = await webhook(
    delivery("check_run", {
      action: "requested_action",
      requested_action: { identifier: "allow" },
      check_run: { id: 55, name: checkName, head_sha: head, app: { id: 4242 } },
      sender: { login: "aj-welch", type: "Bot" },
    }),
    request,
  );
  expect(bot.status).toBe(403);
  expect(check()).toEqual([]);
});

it("ignores another app's check runs, another organization, and unsigned or wrongly signed deliveries", async () => {
  const { calls, request } = github();
  const foreign = await webhook(
    delivery("check_run", {
      action: "requested_action",
      requested_action: { identifier: "allow" },
      check_run: { id: 55, name: checkName, head_sha: head, app: { id: 1 } },
    }),
    request,
  );
  expect(foreign.status).toBe(202);
  const elsewhere = await webhook(
    delivery("check_suite", {
      action: "requested",
      check_suite: { head_sha: head },
      repository: {
        name: "factory",
        full_name: "someone/factory",
        default_branch: "main",
        owner: { login: "someone" },
      },
    }),
    request,
  );
  expect(elsewhere.status).toBe(202);
  const forged = await webhook(
    delivery(
      "check_suite",
      { action: "requested", check_suite: { head_sha: head } },
      "other-secret",
    ),
    request,
  );
  expect(forged.status).toBe(401);
  expect(calls).toEqual([]);
});

it("answers 500 without the app's credentials, and 502 without GitHub's reason when GitHub fails", async () => {
  const { calls, request } = github();
  const unconfigured = await githubRoute(pushed(), undefined, request);
  expect(unconfigured.status).toBe(500);
  expect(calls).toEqual([]);

  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const down = await webhook(
    pushed(),
    async () => new Response("secret upstream body", { status: 503 }),
  );
  expect(down.status).toBe(502);
  expect(await down.text()).toBe("GitHub request failed\n");
  expect(logged).toHaveBeenCalledWith(
    "check_suite: GitHub token request failed with 503",
  );
  logged.mockRestore();
});

it("exports the webhook's spans without keys, tokens, headers or the body", async () => {
  const collector = await startTraceCollector();
  try {
    const { request } = github();
    const delivered = delivery("check_suite", {
      action: "requested",
      check_suite: { head_sha: head },
      note: "secret-webhook-body",
    });
    const probed = new Request(
      "https://factory.example.test/api/github?probe=secret-query-value",
      {
        method: "POST",
        body: await delivered.text(),
        headers: delivered.headers,
      },
    );
    const response = await serve(probed, async () =>
      webhook(probed, tracedFetch(request)),
    );
    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(collector.names().at(-1)).toBe("POST /api/github");
    });
    expect(collector.authenticated()).toBe(true);
    expect(collector.names()).toContain(
      "fetch POST https://api.github.com/repos/quantile-co/factory/check-runs",
    );
    expect(collector.text()).toContain('"http.route"');
    for (const secret of [
      env.QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY.split("\n")[1] ?? "",
      env.QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET,
      "ghs_factory",
      "secret-ingestion-key",
      "secret-query-value",
      "secret-webhook-body",
      "per_page",
      "x-hub-signature",
    ])
      expect(collector.text()).not.toContain(secret.toLowerCase());
  } finally {
    await collector.stop();
  }
});

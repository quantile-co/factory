import { expect, it } from "vitest";
import {
  checkWorkflow,
  delivery,
  env,
  github,
  head,
  jobTokenCommit,
} from "@/__tests__/fixtures/github.ts";
import { githubWebhook } from "@/features/github/server/githubHandler.ts";
import {
  allowedMark,
  checkName,
  renovateMark,
} from "@/features/github/server/githubService.ts";

const pushed = () =>
  delivery("check_suite", {
    action: "requested",
    check_suite: { head_sha: head },
  });

it("passes a commit whose own check.yaml All job passed, and posts the app's own All", async () => {
  const { request, check } = github();
  const response = await githubWebhook(pushed(), env, request);
  expect(response.status).toBe(200);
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
    await githubWebhook(pushed(), env, request);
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
    await githubWebhook(pushed(), env, request);
    expect(check()).toMatchObject([
      { name: checkName, status: "in_progress" },
      { name: "All", status: "in_progress" },
    ]);
    for (const run of check()) expect(run).not.toHaveProperty("conclusion");
  }
});

it("waits for All, fails when it fails, and re-evaluates when it completes or a status named All appears", async () => {
  const waiting = github({ runs: [checkWorkflow(null)] });
  await githubWebhook(pushed(), env, waiting.request);
  expect(waiting.check()[0]).toMatchObject({ status: "in_progress" });

  const failed = github({ runs: [checkWorkflow("failure")] });
  await githubWebhook(pushed(), env, failed.request);
  expect(failed.check()).toMatchObject([
    { name: checkName, conclusion: "failure" },
    { name: "All", conclusion: "failure" },
  ]);

  const completed = github();
  await githubWebhook(
    delivery("check_run", {
      action: "completed",
      check_run: { id: 1, name: "All", head_sha: head, app: { id: 15368 } },
    }),
    env,
    completed.request,
  );
  expect(completed.check()).toMatchObject([
    { name: checkName, conclusion: "success" },
    { name: "All", conclusion: "success" },
  ]);

  // The app's own All finishing does not evaluate again.
  const own = github();
  const ownAll = await githubWebhook(
    delivery("check_run", {
      action: "completed",
      check_run: { id: 2, name: "All", head_sha: head, app: { id: 4242 } },
    }),
    env,
    own.request,
  );
  expect(ownAll.status).toBe(202);
  expect(own.calls).toEqual([]);

  const forged = github({ statuses: [{ context: "All" }] });
  await githubWebhook(
    delivery("status", { sha: head, context: "All", state: "success" }),
    env,
    forged.request,
  );
  expect(forged.check()[0]).toMatchObject({ conclusion: "failure" });

  const other = github();
  const ignored = await githubWebhook(
    delivery("check_run", {
      action: "completed",
      check_run: { id: 1, name: "Test", head_sha: head, app: { id: 15368 } },
    }),
    env,
    other.request,
  );
  expect(ignored.status).toBe(202);
  expect(other.calls).toEqual([]);
});

it("holds a pushed commit that touches a file that could game the checks for an owner", async () => {
  const { calls, request, check } = github({ files: ["pnpm-lock.yaml"] });
  const response = await githubWebhook(pushed(), env, request);

  expect(response.status).toBe(200);
  expect(calls[0]).toMatchObject({
    method: "POST",
    path: "/app/installations/9/access_tokens",
    body: { repositories: ["factory"] },
  });
  expect(check()[0]).toMatchObject({
    name: checkName,
    conclusion: "action_required",
    actions: [{ identifier: "allow" }],
  });
});

it("protects the default branch's configured paths, so a change cannot unprotect what it edits", async () => {
  const config = '{ "protectedPaths": ["apps/web/**"] }';
  // The site is not in the floor: without the config it needs no owner.
  const floor = github({ files: ["apps/web/app/page.tsx"] });
  await githubWebhook(pushed(), env, floor.request);
  expect(floor.check()[0]).toMatchObject({ conclusion: "success" });

  // The default branch protects it, so this change, which also empties the
  // config, is held, and the prompt lists both files.
  const { request, check } = github({
    files: [".github/check.json", "apps/web/app/page.tsx"],
    config,
  });
  await githubWebhook(pushed(), env, request);
  expect(check()[0]).toMatchObject({ conclusion: "action_required" });
  expect(check()[0].output?.summary).toContain("`apps/web/app/page.tsx`");
  expect(check()[0].output?.summary).toContain("`.github/check.json`");
});

it("reads the old check-squared.json until a default branch has check.json", async () => {
  const legacyConfig = '{ "protectedPaths": ["apps/web/**"] }';
  const legacy = github({ files: ["apps/web/app/page.tsx"], legacyConfig });
  await githubWebhook(pushed(), env, legacy.request);
  expect(legacy.check()[0]).toMatchObject({ conclusion: "action_required" });

  // check.json wins: its paths replace the old file's.
  const renamed = github({
    files: ["apps/web/app/page.tsx"],
    config: '{ "protectedPaths": [] }',
    legacyConfig,
  });
  await githubWebhook(pushed(), env, renamed.request);
  expect(renamed.check()[0]).toMatchObject({ conclusion: "success" });
});

it("holds every change while the default branch's config is invalid", async () => {
  const { request, check } = github({
    config: '{ "protectedPaths": "apps/web/**" }',
  });
  await githubWebhook(pushed(), env, request);
  expect(check()[0]).toMatchObject({ conclusion: "action_required" });
});

it("passes a marked Renovate commit without an owner, and not an unmarked job-token commit", async () => {
  const marked = github({
    files: ["pnpm-lock.yaml"],
    commits: [jobTokenCommit],
    marks: [{ name: renovateMark, sha: head }],
  });
  await githubWebhook(pushed(), env, marked.request);
  expect(marked.check()[0]).toMatchObject({ conclusion: "success" });

  const unmarked = github({
    files: ["pnpm-lock.yaml"],
    commits: [jobTokenCommit],
  });
  await githubWebhook(pushed(), env, unmarked.request);
  expect(unmarked.check()).toMatchObject([
    { name: checkName, conclusion: "action_required" },
    { name: "All", conclusion: "success" },
  ]);
});

it("marks a held commit allowed when an organization owner clicks Allow, and keeps it allowed", async () => {
  const { calls, request, check } = github({ files: ["pnpm-lock.yaml"] });
  const response = await githubWebhook(
    delivery("check_run", {
      action: "requested_action",
      requested_action: { identifier: "allow" },
      check_run: { id: 55, name: checkName, head_sha: head, app: { id: 4242 } },
    }),
    env,
    request,
  );
  expect(response.status).toBe(200);
  expect(calls[1].path).toBe("/orgs/quantile-co/memberships/aj-welch");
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
    marks: [{ name: allowedMark, sha: head, title: "Allowed by aj-welch" }],
  });
  await githubWebhook(pushed(), env, later.request);
  expect(later.check()[0]).toMatchObject({ conclusion: "success" });

  // An owner's Allow does not override a forged All.
  const forged = github({
    files: ["pnpm-lock.yaml"],
    statuses: [{ context: "All" }],
    marks: [{ name: allowedMark, sha: head, title: "Allowed by aj-welch" }],
  });
  await githubWebhook(pushed(), env, forged.request);
  expect(forged.check()[0]).toMatchObject({ conclusion: "failure" });
});

it("refuses Allow from a member who is not an owner, or from a non-member", async () => {
  for (const role of ["member", "none"]) {
    const { request, check } = github({ role });
    const response = await githubWebhook(
      delivery("check_run", {
        action: "requested_action",
        requested_action: { identifier: "allow" },
        check_run: {
          id: 55,
          name: checkName,
          head_sha: head,
          app: { id: 4242 },
        },
      }),
      env,
      request,
    );
    expect(response.status).toBe(403);
    expect(check()).toEqual([]);
  }
});

it("ignores another app's check runs and unsigned or wrongly signed deliveries", async () => {
  const { calls, request } = github();
  const foreign = await githubWebhook(
    delivery("check_run", {
      action: "requested_action",
      requested_action: { identifier: "allow" },
      check_run: { id: 55, name: checkName, head_sha: head, app: { id: 1 } },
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

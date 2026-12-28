import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workflowEnv } from "@quantile-co/factory-config/adapters/workflow-env.ts";
import {
  type FakeNamespaceJob,
  fakeNamespaceJob,
} from "@quantile-co/factory-runner/adapters/fakes/fake-namespace-job.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renovateJob } from "./renovate-job.ts";

const factoryApi = "https://factory-seven-gray.vercel.app/api";

let root: string;
let job: FakeNamespaceJob;
let github: Server;
let api: string;
/** Each request GitHub got, as `METHOD path`. */
let requests: string[];
/** Each call the factory app got. */
let calls: { route: string; authorization: string | null; body: unknown }[];
/** How the Check workflow ends on each commit; success unless listed. */
let conclusions: Record<string, string>;

// Renovate's command line: a first or last pass commits renovate/a, a batch
// pass commits renovate/batch, and each records the settings it ran with.
const renovate = `
const fs = require("node:fs");
const config = process.env.RENOVATE_X_STATIC_REPO_CONFIG_FILE;
fs.appendFileSync(process.env.FAKE_RENOVATE_LOG, JSON.stringify({
  log: process.env.LOG_FILE,
  report: process.env.RENOVATE_REPORT_PATH,
  type: process.env.RENOVATE_REPORT_TYPE,
  checked: process.env.RENOVATE_CHECKED_BRANCHES,
  rules: config ? JSON.parse(fs.readFileSync(config, "utf8")).packageRules.length : undefined,
  provider: process.env.QUANTILE_FACTORY_NIX_CACHE,
}) + "\\n");
const line = (line) => fs.appendFileSync(process.env.LOG_FILE, JSON.stringify(line) + "\\n");
if (config) line({ msg: "Branch updated", branch: "renovate/batch", commitSha: "batch-sha" });
else if (process.env.LOG_FILE.endsWith("first.ndjson")) line({ msg: "Branch created", branch: "renovate/a", commitSha: "a-sha" });
fs.writeFileSync(process.env.RENOVATE_REPORT_PATH, JSON.stringify({ repositories: { "quantile-co/factory": { branches: [
  { branchName: "renovate/a", upgrades: [{ depName: "a", packageFile: "package.json", updateType: "minor", newVersion: "2.0.0" }] },
  { branchName: "renovate/b", upgrades: [{ depName: "b", packageFile: "package.json", updateType: "minor", newVersion: "3.0.0" }] },
] } } }));
`;

function passes(): Record<string, unknown>[] {
  return readFileSync(join(root, "renovate-passes"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "factory-renovate-job-"));
  requests = [];
  calls = [];
  conclusions = {};
  const runs: string[] = [];
  github = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname.replace("/repos/quantile-co/factory", "");
    requests.push(`${request.method} ${path}${url.search}`);
    const answer = (body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(200, headers);
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== "Bearer job-token") {
      response.writeHead(401);
      response.end();
    } else if (path === "/git/matching-refs/heads/renovate/")
      // Two pages: the second is named by the first's link header.
      if (url.searchParams.get("page") === "2")
        answer([
          { ref: "refs/heads/renovate/b", object: { sha: "b-sha" } },
          { ref: "refs/heads/renovate/batch", object: { sha: "stale" } },
        ]);
      else
        answer([{ ref: "refs/heads/renovate/a", object: { sha: "a-sha" } }], {
          link: `<${api}/repos/quantile-co/factory/git/matching-refs/heads/renovate/?per_page=100&page=2>; rel="next"`,
        });
    else if (path === "/actions/workflows/check.yaml/runs") {
      const sha = url.searchParams.get("head_sha") ?? "";
      if (!runs.includes(sha)) runs.push(sha);
      answer({ workflow_runs: [{ id: runs.indexOf(sha) }] });
    } else if (path.startsWith("/actions/runs/")) {
      const sha = runs[Number(path.split("/").at(-1))] ?? "";
      answer({
        status: "completed",
        conclusion: conclusions[sha] ?? "success",
      });
    } else if (path.endsWith("/check-runs"))
      answer({
        check_runs:
          url.searchParams.get("app_id") === "6260962"
            ? [
                { status: "in_progress", conclusion: null },
                { status: "completed", conclusion: "success" },
              ]
            : [],
      });
    else {
      response.writeHead(204);
      response.end();
    }
  });
  await new Promise<void>((resolve) => {
    github.listen(0, "127.0.0.1", resolve);
  });
  const address = github.address();
  if (address === null || typeof address === "string")
    throw new Error("The fake GitHub has no port");
  api = `http://127.0.0.1:${address.port}`;
  job = await fakeNamespaceJob(root, "renovate", {
    GITHUB_API_URL: api,
    GITHUB_SERVER_URL: "https://github.test",
    GH_TOKEN: "job-token",
    QUANTILE_FACTORY_NIX_CACHE: "namespace",
    FAKE_RENOVATE_LOG: join(root, "renovate-passes"),
  });
  mkdirSync(join(root, "renovate/bin"), { recursive: true });
  writeFileSync(
    join(root, "renovate/bin/renovate"),
    `#!${process.execPath}\n${renovate}`,
  );
  chmodSync(join(root, "renovate/bin/renovate"), 0o755);
  // The factory app's address is fixed; every other request goes out as is.
  const request = fetch;
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(`${factoryApi}/`)) return request(input, init);
      calls.push({
        route: url.slice(factoryApi.length + 1),
        authorization: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(
          typeof init?.body === "string" ? init.body : "null",
        ) as unknown,
      });
      return new Response("{}");
    },
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await job.close();
  await new Promise((resolve) => {
    github.close(resolve);
  });
  rmSync(root, { recursive: true, force: true });
});

it("runs Renovate, checks each update branch and has the factory app merge the batch", async () => {
  await renovateJob(workflowEnv(job.environment));
  // Renovate ran three times; only the batch pass is pinned to its updates.
  expect(passes()).toEqual([
    {
      log: join(root, "renovate-first.ndjson"),
      report: join(root, "report-first.json"),
      type: "file",
    },
    {
      log: join(root, "renovate-batch-1.ndjson"),
      report: join(root, "report-batch-1.json"),
      type: "file",
      checked: "renovate/batch",
      // One rule turns everything off; each of the two updates adds two.
      rules: 5,
    },
    {
      log: join(root, "renovate-last.ndjson"),
      report: join(root, "report-last.json"),
      type: "file",
    },
  ]);
  // The factory app is asked with this run's OIDC token for its audience.
  expect(calls).toEqual([
    {
      route: "renovate",
      authorization: "Bearer oidc for quantile-factory",
      body: { commits: ["a-sha"] },
    },
    {
      route: "renovate",
      authorization: "Bearer oidc for quantile-factory",
      body: { commits: ["batch-sha"] },
    },
    {
      route: "renovate/merge",
      authorization: "Bearer oidc for quantile-factory",
      body: { sha: "batch-sha" },
    },
  ]);
  expect(requests.filter((request) => !request.startsWith("GET"))).toEqual([
    "POST /actions/workflows/check.yaml/dispatches",
    "POST /actions/workflows/check.yaml/dispatches",
    "DELETE /git/refs/heads/renovate/batch",
  ]);
  expect(requests).toContain(
    "GET /git/matching-refs/heads/renovate/?per_page=100&page=2",
  );
  expect(requests).toContain(
    "GET /commits/b-sha/check-runs?check_name=All&app_id=6260962",
  );
});

it("fails when an update does not pass Check, and says where to read why", async () => {
  conclusions["b-sha"] = "failure";
  await expect(renovateJob(workflowEnv(job.environment))).rejects.toThrow(
    "Renovate left updates that do not pass Check",
  );
  expect(console.log).toHaveBeenCalledWith(
    expect.stringMatching(
      /^::warning::Check failed on renovate\/b: https:\/\/github\.test\/quantile-co\/factory\/actions\/runs\/\d+$/u,
    ),
  );
  // The update that passed is still merged.
  expect(calls.at(-1)).toMatchObject({ route: "renovate/merge" });
  expect(passes()[1]?.rules).toBe(3);
});

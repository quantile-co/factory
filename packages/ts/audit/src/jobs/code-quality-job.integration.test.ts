import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workflowEnv } from "@quantile-co/factory-config/adapters/workflow-env.ts";
import {
  type FakeNamespaceJob,
  fakeNamespaceJob,
} from "@quantile-co/factory-runner/adapters/fakes/fake-namespace-job.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { marker } from "../types/tracking-issue.ts";
import { codeQualityJob } from "./code-quality-job.ts";

const finding = {
  number: 9,
  rule: { severity: "warning" },
  location: { path: "src/index.ts", start_line: 4 },
};

interface Issue {
  number: number;
  body: string;
  state: string;
  pull_request?: object;
}

let root: string;
let job: FakeNamespaceJob;
let github: Server;
let origin: string;
/** What GitHub lists: each page of findings, and the bot's issues. */
let pages: unknown[][];
/** The findings page GitHub fails to serve. */
let failing: number | undefined;
let issues: Issue[];
/** Each request GitHub received, as `<method> <path and query>`. */
let requests: string[];
let logged: string[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "factory-audit-job-"));
  pages = [[finding]];
  failing = undefined;
  issues = [];
  requests = [];
  github = createServer((request, response) => {
    const url = new URL(request.url ?? "/", origin);
    requests.push(`${request.method} ${url.pathname}${url.search}`);
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (
        request.headers.authorization !== "Bearer fixture-github-token" ||
        request.headers["x-github-api-version"] !== "2026-03-10"
      ) {
        response.writeHead(401).end();
        return;
      }
      if (url.pathname === "/repos/quantile-co/factory/code-quality/findings") {
        const page = Number(url.searchParams.get("page") ?? "1");
        const items = pages[page - 1];
        if (items === undefined || page === failing) {
          response.writeHead(503).end();
          return;
        }
        // GitHub names the next page until the last.
        if (page < pages.length) {
          url.searchParams.set("page", `${page + 1}`);
          response.setHeader("link", `<${url.href}>; rel="next"`);
        }
        response.end(JSON.stringify(items));
        return;
      }
      if (request.method === "GET") {
        response.end(JSON.stringify(issues));
        return;
      }
      // Each write names the body, and POST a title or PATCH a state.
      const written = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        title?: string;
        body: string;
        state?: string;
      };
      const number = Number(url.pathname.split("/").at(-1));
      const existing = issues.find((issue) => issue.number === number);
      if (existing === undefined)
        issues.push({ number: 42, body: written.body, state: "open" });
      else
        Object.assign(existing, {
          body: written.body,
          state: written.state ?? existing.state,
        });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => {
    github.listen(0, "127.0.0.1", resolve);
  });
  const address = github.address();
  if (address === null || typeof address === "string")
    throw new Error("The GitHub API has no port");
  origin = `http://127.0.0.1:${address.port}`;
  job = await fakeNamespaceJob(root, "audit", {
    GITHUB_API_URL: origin,
    GITHUB_SERVER_URL: "https://github.example",
    GH_TOKEN: "fixture-github-token",
  });
  logged = [];
  vi.spyOn(console, "log").mockImplementation((message: string) => {
    logged.push(message);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await job.close();
  await new Promise<void>((resolve) => {
    github.close(() => {
      resolve();
    });
  });
  rmSync(root, { recursive: true, force: true });
});

async function run(): Promise<string | undefined> {
  await codeQualityJob(workflowEnv(job.environment));
  return logged.at(-1);
}

it("keeps one issue in line through new, changed, cleared and returning findings", async () => {
  expect(await run()).toBe("Code Quality tracking issue: created");
  expect(issues).toEqual([
    {
      number: 42,
      state: "open",
      body: `${marker}\n\nOpen Standard findings: **1**. [View in Security and quality](https://github.example/quantile-co/factory/security).\n\n- Finding 9 — **warning** — <code>src/index.ts:4</code>`,
    },
  ]);
  expect(await run()).toBe("Code Quality tracking issue: unchanged");
  pages = [[{ ...finding, number: 10 }]];
  expect(await run()).toBe("Code Quality tracking issue: updated");
  pages = [[]];
  expect(await run()).toBe("Code Quality tracking issue: closed");
  expect(issues[0]?.state).toBe("closed");
  pages = [[finding]];
  expect(await run()).toBe("Code Quality tracking issue: reopened");
  expect(issues).toHaveLength(1);
  expect(issues[0]?.state).toBe("open");
  expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([
    "POST /repos/quantile-co/factory/issues",
    "PATCH /repos/quantile-co/factory/issues/42",
    "PATCH /repos/quantile-co/factory/issues/42",
    "PATCH /repos/quantile-co/factory/issues/42",
  ]);
});

it("reads every page of findings, and only the issues GitHub Actions opened", async () => {
  pages = [[finding], [{ ...finding, number: 3, location: { path: "b.ts" } }]];
  // A pull request and a person's issue that quote the marker are not it.
  issues = [
    { number: 7, body: `${marker} copied`, state: "open", pull_request: {} },
    { number: 8, body: `See ${marker}`, state: "open" },
  ];
  expect(await run()).toBe("Code Quality tracking issue: created");
  expect(requests).toEqual([
    "GET /repos/quantile-co/factory/code-quality/findings?state=open&per_page=100",
    "GET /repos/quantile-co/factory/code-quality/findings?state=open&per_page=100&page=2",
    "GET /repos/quantile-co/factory/issues?state=all&per_page=100&creator=github-actions%5Bbot%5D",
    "POST /repos/quantile-co/factory/issues",
  ]);
  expect(issues.at(-1)?.body).toContain(
    "- Finding 3 — **warning** — <code>b.ts:?</code>\n- Finding 9 —",
  );
});

it("does not touch issues when a later findings page fails", async () => {
  // GitHub names a second page it then fails to serve.
  pages = [[finding], [finding]];
  failing = 2;
  await expect(run()).rejects.toThrow(
    "GitHub API GET /repos/quantile-co/factory/code-quality/findings failed (HTTP 503)",
  );
  expect(requests).toEqual([
    "GET /repos/quantile-co/factory/code-quality/findings?state=open&per_page=100",
    "GET /repos/quantile-co/factory/code-quality/findings?state=open&per_page=100&page=2",
  ]);
});

it("refuses a finding it does not understand, and a next page elsewhere", async () => {
  pages = [[{ ...finding, rule: { severity: "fatal" } }]];
  await expect(run()).rejects.toThrow("Unexpected GitHub Code Quality finding");
  github.prependListener("request", (_request, response) => {
    response.setHeader("link", '<https://elsewhere.example/next>; rel="next"');
  });
  pages = [[finding]];
  await expect(run()).rejects.toThrow("Unexpected GitHub pagination URL");
  expect(issues).toEqual([]);
});

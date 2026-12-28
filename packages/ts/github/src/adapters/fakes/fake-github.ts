// A fake GitHub REST API and webhook deliveries for route tests.
import { createHmac, generateKeyPairSync } from "node:crypto";
import type { Repository } from "../../types/repository.ts";

/** A commit as GitHub's REST API returns it. */
export interface FakeCommit {
  readonly sha: string;
  readonly author: { readonly login: string; readonly id: number } | null;
  readonly committer: { readonly login: string } | null;
  readonly commit: { readonly verification: { readonly verified: boolean } };
}

export const env = {
  QUANTILE_FACTORY_GITHUB_APP_ID: "4242",
  QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
    modulusLength: 2048,
  })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET: "webhook-secret",
};
export const repository: Repository = {
  name: "factory",
  full_name: "quantile-co/factory",
  default_branch: "main",
  owner: { login: "quantile-co" },
};
export const head = "c0ffee".padEnd(40, "0");

export function delivery(
  event: string,
  payload: object,
  secret = env.QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET,
): Request {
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

export const person: FakeCommit = {
  sha: head,
  author: { login: "aj-welch", id: 1 },
  committer: { login: "aj-welch" },
  commit: { verification: { verified: true } },
};
/** A commit made with a workflow's job token, as github-actions[bot]. */
export const jobTokenCommit: FakeCommit = {
  ...person,
  author: { login: "github-actions[bot]", id: 41898282 },
  committer: { login: "web-flow" },
};

interface Run {
  readonly id: number;
  readonly path: string;
  readonly head_sha: string;
  readonly jobs: readonly {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
  }[];
}

interface Posted {
  readonly name: string;
  readonly head_sha: string;
  readonly conclusion?: string;
  readonly output?: { readonly title?: string; readonly summary?: string };
}

export interface FakeGitHub {
  readonly calls: { method: string; path: string; body: unknown }[];
  readonly request: typeof fetch;
  /** The check runs the app posted, in order. */
  readonly check: () => Posted[];
}

/** check.yaml's run on head, with its All job. */
export const checkWorkflow = (
  conclusion: string | null = "success",
  overrides: Partial<Run> = {},
): Run => ({
  id: 70,
  path: ".github/workflows/check.yaml",
  head_sha: head,
  jobs: [
    {
      name: "All",
      status: conclusion === null ? "in_progress" : "completed",
      conclusion,
    },
  ],
  ...overrides,
});

interface FakeGitHubOptions {
  readonly files?: readonly string[];
  readonly commits?: readonly FakeCommit[];
  readonly role?: string;
  readonly runs?: readonly Run[];
  readonly statuses?: readonly { readonly context: string }[];
  readonly marks?: readonly {
    readonly name: string;
    readonly sha: string;
    readonly title?: string;
  }[];
  /** The default branch's factory.json; absent when undefined. */
  readonly config?: string;
  /** How head compares with main. */
  readonly compared?: "ahead" | "identical" | "diverged";
  /** Main moved, so GitHub refuses to fast-forward it. */
  readonly moved?: boolean;
  /** GitHub does not list the check runs the app posts yet. */
  readonly lagging?: boolean;
}

/** One call to the fake, with the path inside the repository. */
interface Call {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly body: unknown;
}

/** What the fake holds: its options with defaults, and the posted check runs. */
interface State extends Required<Omit<FakeGitHubOptions, "config">> {
  readonly config: string | undefined;
  /** Every check run there is: the marks, then what the app posted. */
  readonly posted: () => readonly Posted[];
  readonly post: (run: Posted) => void;
}

const missing = (status = 404): Response => new Response("", { status });

// The repository itself, its branches and who may act on it.
function repositoryReply(state: State, call: Call): Response | undefined {
  const { path, method, url, body } = call;
  if (path.endsWith("/access_tokens"))
    return Response.json(
      { token: "ghs_factory", expires_at: "2030-01-01T00:00:00Z" },
      { status: 201 },
    );
  if (path === "/installation") return Response.json({ id: 9 });
  if (path === "") return Response.json(repository);
  if (path.startsWith("/compare/"))
    return Response.json({
      status: state.compared,
      files: state.files.map((filename) => ({ filename })),
      commits: state.commits,
      total_commits: state.commits.length,
    });
  if (path === "/contents/factory.json")
    return state.config === undefined || url.searchParams.get("ref") !== "main"
      ? missing()
      : Response.json({
          content: Buffer.from(state.config).toString("base64"),
        });
  if (path === "/git/refs/heads/main" && method === "PATCH")
    return state.moved ? missing(422) : Response.json({ object: body });
  if (path.startsWith("/orgs/") && path.includes("/memberships/"))
    return state.role === "none"
      ? missing()
      : Response.json({ role: state.role, state: "active" });
  return undefined;
}

// One commit, its statuses and its check runs.
function commitReply(state: State, call: Call): Response | undefined {
  const match = /^\/commits\/(\w+)(\/.*)?$/.exec(call.path);
  if (match === null) return undefined;
  const [, sha, rest] = match;
  if (rest === "/status") return Response.json({ statuses: state.statuses });
  if (rest === "/check-runs") {
    const listed = state.lagging
      ? state.posted().slice(0, state.marks.length)
      : state.posted();
    return Response.json({
      check_runs:
        call.url.searchParams.get("app_id") === "4242"
          ? listed.filter(({ head_sha }) => head_sha === sha)
          : [],
    });
  }
  const commit = state.commits.find((candidate) => candidate.sha === sha);
  return commit === undefined
    ? missing(422)
    : Response.json({
        ...commit,
        files: state.files.map((filename) => ({ filename })),
      });
}

// Workflow runs, their jobs, and the check runs the app posts.
function runReply(state: State, call: Call): Response | undefined {
  const { path, method, url, body } = call;
  if (path === "/actions/runs")
    return Response.json({
      workflow_runs: state.runs.filter(
        ({ head_sha }) => head_sha === url.searchParams.get("head_sha"),
      ),
    });
  const jobs = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path);
  if (jobs !== null)
    return Response.json({
      jobs: state.runs.find(({ id }) => id === Number(jobs[1]))?.jobs ?? [],
    });
  if (path === "/check-runs" && method === "POST") {
    // The app under test posts check runs in this shape.
    state.post(body as Posted);
    return Response.json({}, { status: 201 });
  }
  return undefined;
}

/** A fake GitHub REST API for one repository, recording every call. */
export function github(options: FakeGitHubOptions = {}): FakeGitHub {
  const marks = options.marks ?? [];
  const posted: Posted[] = marks.map(({ name, sha, title = "" }) => ({
    name,
    head_sha: sha,
    conclusion: "success",
    output: { title },
  }));
  const state: State = {
    files: ["README.md"],
    commits: [person],
    role: "admin",
    runs: [checkWorkflow()],
    statuses: [],
    compared: "ahead",
    moved: false,
    lagging: false,
    ...options,
    config: options.config,
    marks,
    posted: () => posted,
    post: (run) => posted.push(run),
  };
  const calls: { method: string; path: string; body: unknown }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const body: unknown =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    const call = {
      method,
      path: url.pathname.replace("/repos/quantile-co/factory", ""),
      url,
      body,
    };
    return (
      repositoryReply(state, call) ??
      commitReply(state, call) ??
      runReply(state, call) ??
      missing()
    );
  };
  const check = (): Posted[] => posted.slice(marks.length);
  return { calls, request, check };
}

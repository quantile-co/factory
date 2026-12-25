import { createPrivateKey, sign } from "node:crypto";
import {
  type Commit,
  factoryConfigFile,
  evaluate,
  isJobTokenCommit,
  parseProtectedPaths,
  type Verdict,
} from "@quantile-co/factory-shared/features/check/squared";

export const githubApi = "https://api.github.com";
export const organization = "quantile-co";

const base64url = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url");

/** A ten-minute JWT that authenticates as the GitHub App itself. */
export function appJwt(appId: string, privateKey: string, now: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }),
  );
  const unsigned = `${header}.${claims}`;
  const signature = sign(
    "sha256",
    Buffer.from(unsigned),
    createPrivateKey(privateKey),
  );
  return `${unsigned}.${base64url(signature)}`;
}

export function githubHeaders(authorization: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: authorization,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export class GitHubFailure extends Error {
  readonly status: number;

  constructor(step: string, status: number) {
    // Only the step and status: never a token, header or response body.
    super(`GitHub ${step} request failed with ${status}`);
    this.status = status;
  }
}

/**
 * Creates an installation token, limited to `repositories` when given; GitHub
 * sets its one-hour expiry.
 */
export async function installationToken(
  jwt: string,
  installationId: number,
  request: typeof fetch,
  repositories?: readonly string[],
): Promise<{ token: string; expires_at: string }> {
  const response = await request(
    `${githubApi}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: githubHeaders(`Bearer ${jwt}`),
      body: repositories ? JSON.stringify({ repositories }) : undefined,
    },
  );
  if (!response.ok) throw new GitHubFailure("token", response.status);
  // GitHub documents this response shape for a successful token request.
  return (await response.json()) as { token: string; expires_at: string };
}

// The quantile-factory GitHub App: Check squared, the check on the checks.

/** The check that main's ruleset requires from the quantile-factory app. */
export const checkName = "Check squared";
/** Marks the app posts on a commit; only this app can post its check runs. */
export const allowedMark = "Owner allowed";
export const renovateMark = "Renovate commit";
export const allow = "allow";

/**
 * A workflow on any branch can report All on any commit. So Check squared
 * passes only when the All job of a check.yaml run on that exact commit
 * passed; check.yaml is itself a file only an owner can allow. The app also
 * posts that result as its own All, which main's ruleset requires: GitHub
 * ignores Actions' All from workflow_dispatch runs, and Renovate dispatches
 * Check because its job-token pushes start no workflow.
 */
export const actionsAppId = 15368;
export const ciCheck = "All";
const ciWorkflow = ".github/workflows/check.yaml";

export interface GitHubEnv {
  // process.env, which also holds Vercel's own variables.
  readonly [name: string]: string | undefined;
  readonly QUANTILE_FACTORY_GITHUB_APP_ID?: string;
  /** The quantile-factory app's PEM private key. */
  readonly QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY?: string;
  readonly QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET?: string;
}

export interface Repository {
  readonly name: string;
  readonly full_name: string;
  readonly default_branch: string;
  readonly owner: { readonly login: string };
}

/** Calls the GitHub REST API as one installation; throws GitHubFailure. */
export type GitHub = (
  path: string,
  init?: { readonly method?: string; readonly body?: string },
) => Promise<unknown>;

export async function installationClient(
  jwt: string,
  installationId: number,
  repositoryName: string,
  request: typeof fetch,
): Promise<{ token: string; github: GitHub }> {
  const { token } = await installationToken(jwt, installationId, request, [
    repositoryName,
  ]);
  const github: GitHub = async (path, init = {}) => {
    const response = await request(`${githubApi}${path}`, {
      ...init,
      headers: githubHeaders(`token ${token}`),
    });
    if (!response.ok) throw new GitHubFailure(path, response.status);
    const data: unknown = await response.json();
    return data;
  };
  return { token, github };
}

/** The titles of this app's successful marks on a commit, by mark name. */
export async function marks(
  repository: Repository,
  sha: string,
  appId: string,
  github: GitHub,
): Promise<Map<string, string>> {
  // GitHub documents this response shape for a commit's check runs.
  const { check_runs: runs } = (await github(
    `/repos/${repository.full_name}/commits/${sha}/check-runs?app_id=${appId}&filter=all&per_page=100`,
  )) as {
    check_runs: {
      name: string;
      conclusion: string | null;
      output: { title: string | null };
    }[];
  };
  return new Map(
    runs
      .filter(({ conclusion }) => conclusion === "success")
      .map(({ name, output }) => [name, output.title ?? ""]),
  );
}

/**
 * Whether the All job of a check.yaml run on this exact commit passed. It
 * reads the job itself: any workflow's job token can post a commit status,
 * or with checks write a check run, named All on any commit, so a commit
 * status named All fails the commit and check runs don't count.
 */
async function ci(
  repository: Repository,
  sha: string,
  github: GitHub,
): Promise<"passed" | "pending" | "failed"> {
  const repo = `/repos/${repository.full_name}`;
  // GitHub documents this response shape for a commit's combined status.
  const { statuses } = (await github(
    `${repo}/commits/${sha}/status?per_page=100`,
  )) as { statuses: { context: string }[] };
  if (statuses.some(({ context }) => context === ciCheck)) return "failed";
  // GitHub documents this response shape for a repository's workflow runs.
  const { workflow_runs: workflowRuns } = (await github(
    `${repo}/actions/runs?head_sha=${sha}&per_page=100`,
  )) as { workflow_runs: { id: number; path: string; head_sha: string }[] };
  const jobs: { name: string; status: string; conclusion: string | null }[] =
    [];
  for (const run of workflowRuns)
    if (run.path === ciWorkflow && run.head_sha === sha)
      jobs.push(
        // GitHub documents this response shape for a workflow run's jobs.
        ...(
          (await github(
            `${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
          )) as { jobs: typeof jobs }
        ).jobs.filter(({ name }) => name === ciCheck),
      );
  if (jobs.some(({ conclusion }) => conclusion === "success")) return "passed";
  if (jobs.length === 0 || jobs.some(({ status }) => status !== "completed"))
    return "pending";
  return "failed";
}

/**
 * The repository's own protected paths, read from the default branch so the
 * change under evaluation cannot unprotect what it edits. A missing file adds
 * none; an invalid one is undefined, which holds the change.
 */
async function protectedPaths(
  repository: Repository,
  github: GitHub,
): Promise<readonly string[] | undefined> {
  try {
    // GitHub documents this response shape for a file's contents.
    const { content } = (await github(
      `/repos/${repository.full_name}/contents/${factoryConfigFile}?ref=${encodeURIComponent(repository.default_branch)}`,
    )) as { content?: string };
    return parseProtectedPaths(
      Buffer.from(content ?? "", "base64").toString("utf8"),
    );
  } catch (error) {
    if (error instanceof GitHubFailure && error.status === 404) return [];
    throw error;
  }
}

interface CompareFile {
  filename: string;
  previous_filename?: string;
}

async function changes(
  repository: Repository,
  headSha: string,
  appId: string,
  github: GitHub,
  headMarks: ReadonlyMap<string, string>,
): Promise<Verdict> {
  const base = encodeURIComponent(repository.default_branch);
  // GitHub documents this response shape for a commit comparison.
  const [compare, paths] = await Promise.all([
    github(
      `/repos/${repository.full_name}/compare/${base}...${headSha}?per_page=100`,
    ) as Promise<{
      files?: CompareFile[];
      commits: Commit[];
      total_commits: number;
    }>,
    protectedPaths(repository, github),
  ]);
  const files = (compare.files ?? []).flatMap((file) =>
    file.previous_filename === undefined
      ? [file.filename]
      : [file.filename, file.previous_filename],
  );
  // Look up Renovate marks only when they could exempt the change.
  const marked = new Set<string>();
  if (compare.commits.every(isJobTokenCommit))
    for (const { sha } of compare.commits)
      if (
        (sha === headSha
          ? headMarks
          : await marks(repository, sha, appId, github)
        ).has(renovateMark)
      )
        marked.add(sha);
  return evaluate({
    files,
    commits: compare.commits,
    marked,
    // GitHub lists at most 300 files and pages the commits.
    truncated:
      (compare.files ?? []).length >= 300 ||
      compare.commits.length < compare.total_commits,
    protectedPaths: paths,
  });
}

/** Evaluates Check squared on a commit and posts the result. */
export async function postCheck(
  repository: Repository,
  headSha: string,
  appId: string,
  github: GitHub,
  allowedNow?: string,
): Promise<string> {
  const headMarks = await marks(repository, headSha, appId, github);
  const [state, verdict] = await Promise.all([
    ci(repository, headSha, github),
    changes(repository, headSha, appId, github, headMarks),
  ]);
  // GitHub can list a commit's check runs without the mark just posted.
  const allowedBy = allowedNow ?? headMarks.get(allowedMark);
  const held = verdict.conclusion !== "success" && allowedBy === undefined;
  const ciSummary =
    state === "passed"
      ? "The All job of this commit's Check workflow passed."
      : state === "pending"
        ? "Waiting for the All job of this commit's Check workflow."
        : "The All job of this commit's Check workflow did not pass, or a commit status named All is set on this commit. Only the Check workflow may report All.";
  const summary = `${verdict.summary}\n\n${ciSummary}`;
  const result =
    state === "failed"
      ? {
          conclusion: "failure",
          output: { title: "All did not pass on this commit", summary },
        }
      : held
        ? {
            conclusion: "action_required",
            details_url: `https://github.com/${repository.full_name}/compare/${repository.default_branch}...${headSha}`,
            output: { title: verdict.title, summary },
            actions: [
              {
                label: "Allow",
                description: "An organization owner allows the change",
                identifier: allow,
              },
            ],
          }
        : state === "pending"
          ? {
              status: "in_progress",
              output: { title: "Waiting for All", summary },
            }
          : {
              conclusion: "success",
              output: {
                title:
                  verdict.conclusion === "success"
                    ? verdict.title
                    : (allowedBy ?? ""),
                summary,
              },
            };
  // The app's own All, which main requires, mirrors the real All job.
  const all =
    state === "pending"
      ? { status: "in_progress", output: { title: "Waiting for Check" } }
      : {
          conclusion: state === "passed" ? "success" : "failure",
          output: {
            title: state === "passed" ? "Check passed" : "Check did not pass",
          },
        };
  for (const [name, run] of [
    [checkName, result],
    [ciCheck, { ...all, output: { ...all.output, summary: ciSummary } }],
  ] as const)
    await github(`/repos/${repository.full_name}/check-runs`, {
      method: "POST",
      body: JSON.stringify({ name, head_sha: headSha, ...run }),
    });
  return result.conclusion ?? result.status ?? "";
}

/** Whether `login` is an active owner of the organization. */
export async function isOwner(
  login: string,
  request: typeof fetch,
  token: string,
): Promise<boolean> {
  const response = await request(
    `${githubApi}/orgs/${organization}/memberships/${encodeURIComponent(login)}`,
    { headers: githubHeaders(`token ${token}`) },
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new GitHubFailure("membership", response.status);
  // GitHub documents this response shape for an organization membership.
  const { role, state } = (await response.json()) as {
    role: string;
    state: string;
  };
  return role === "admin" && state === "active";
}

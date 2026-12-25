import {
  type Commit,
  isDependencyFile,
  isJobTokenCommit,
} from "@quantile-co/factory-shared/features/check/squared";
import {
  isMarkBody,
  isMergeBody,
  maxCommits,
} from "@quantile-co/factory-shared/features/renovate/types";
import {
  checkName,
  type GitHub,
  GitHubFailure,
  marks,
  postCheck,
  type Repository,
  renovateMark,
} from "@/features/github/server/githubService.ts";

// GitHub lists at most 300 of a commit's files per page.
const maxFiles = 300;

/** A JSON response for the handler to send. */
export interface Reply {
  readonly status: number;
  readonly body: object;
}

const reply = (status: number, body: object): Reply => ({ status, body });

/** Calls GitHub as the quantile-factory app in the calling repository. */
export type Connect = () => Promise<{ github: GitHub; repo: Repository }>;

/** What GitHub returned, or undefined when the SHA is not in the repository. */
async function found<T>(read: Promise<unknown>): Promise<T | undefined> {
  try {
    // Callers name the response shape GitHub documents for what they read.
    return (await read) as T;
  } catch (error) {
    if (!(error instanceof GitHubFailure) || ![404, 422].includes(error.status))
      throw error;
    return undefined;
  }
}

/**
 * Renovate's workflow on main calls this with the commits Renovate just made.
 * Each one that GitHub signed for the job token, and that changes only
 * dependency files, gets the quantile-factory app's Renovate mark, so Check
 * squared lets it change dependency pins without an owner. Anything else
 * Renovate changes needs an owner's Allow.
 */
export async function markCommits(
  body: unknown,
  connect: Connect,
  appId: string,
): Promise<Reply> {
  if (!isMarkBody(body))
    return reply(400, {
      error: `Expected {"commits": [...]} with at most ${maxCommits} full SHAs`,
    });
  const { commits } = body;
  if (commits.length === 0) return reply(200, { marked: [] });

  const { github, repo } = await connect();
  const marked: string[] = [];
  const rejected: string[] = [];
  for (const sha of new Set(commits)) {
    // GitHub documents this response shape for a commit.
    const commit = await found<
      Commit & {
        files?: { filename: string; previous_filename?: string }[];
      }
    >(github(`/repos/${repo.full_name}/commits/${sha}?per_page=${maxFiles}`));
    const files = commit?.files ?? [];
    if (
      commit === undefined ||
      !isJobTokenCommit(commit) ||
      files.length === 0 ||
      files.length >= maxFiles ||
      !files.every(
        (file) =>
          isDependencyFile(file.filename) &&
          (file.previous_filename === undefined ||
            isDependencyFile(file.previous_filename)),
      )
    ) {
      rejected.push(sha);
      continue;
    }
    await github(`/repos/${repo.full_name}/check-runs`, {
      method: "POST",
      body: JSON.stringify({
        name: renovateMark,
        head_sha: sha,
        conclusion: "success",
        output: {
          title: "Made by Renovate on main",
          summary:
            "Renovate's workflow on main made this commit with its job token.",
        },
      }),
    });
    await postCheck(repo, sha, appId, github);
    marked.push(sha);
  }
  return reply(rejected.length === 0 ? 200 : 422, { marked, rejected });
}

/**
 * Renovate's workflow on main calls this with a renovate/batch commit that
 * passed Check. Only people and this app may update main (#213), so the app
 * fast-forwards main to the commit, and only when every new commit is one
 * this app marked as Renovate's and Check squared passes on it.
 */
export async function mergeBatch(
  body: unknown,
  connect: Connect,
  appId: string,
): Promise<Reply> {
  if (!isMergeBody(body))
    return reply(400, { error: 'Expected {"sha": "..."} with a full SHA' });
  const { sha } = body;

  const { github, repo } = await connect();
  const main = encodeURIComponent(repo.default_branch);
  // GitHub documents this response shape for a commit comparison.
  const compare = await found<{
    status: string;
    commits: Commit[];
    total_commits: number;
  }>(github(`/repos/${repo.full_name}/compare/${main}...${sha}?per_page=100`));
  if (compare === undefined)
    return reply(422, { error: `${sha} is not a commit in ${repo.name}` });
  // A retry after a merge whose response was lost finds main there already.
  if (compare.status === "identical") return reply(200, { merged: sha });
  if (compare.status !== "ahead")
    return reply(409, {
      error: `${repo.default_branch} moved, so ${sha} is no longer a fast-forward`,
    });

  let renovate = compare.commits.length === compare.total_commits;
  for (const commit of compare.commits)
    renovate &&=
      isJobTokenCommit(commit) &&
      (await marks(repo, commit.sha, appId, github)).has(renovateMark);
  if (!renovate)
    return reply(422, {
      error:
        "Every new commit must be one Renovate's workflow made and this app marked",
    });
  if ((await postCheck(repo, sha, appId, github)) !== "success")
    return reply(422, { error: `${checkName} has not passed on ${sha}` });

  try {
    await github(`/repos/${repo.full_name}/git/refs/heads/${main}`, {
      method: "PATCH",
      body: JSON.stringify({ sha, force: false }),
    });
  } catch (error) {
    // GitHub refuses a ref update that is not a fast-forward.
    if (!(error instanceof GitHubFailure) || error.status !== 422) throw error;
    return reply(409, {
      error: `${repo.default_branch} moved, so ${sha} is no longer a fast-forward`,
    });
  }
  return reply(200, { merged: sha });
}

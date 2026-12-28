// POST /api/renovate: Renovate's workflow on main reports the commits
// Renovate just made, with its OIDC token; each dependency-only job-token
// commit gets the Renovate mark.
import {
  githubAppEnv,
  type GitHubAppEnv,
} from "@quantile-co/factory-config/adapters/web-env.ts";
import {
  appJwt,
  repositoryInstallation,
} from "@quantile-co/factory-github/adapters/github-client.ts";
import { errorReply, json } from "../adapters/error-response.ts";
import { GitHubCommitReader } from "../adapters/github-commit-reader.ts";
import { GitHubReporter } from "../adapters/github-reporter.ts";
import { jsonBody, renovateCaller } from "../adapters/oidc-caller.ts";
import { mark } from "../services/mark.ts";
import { isMarkBody, maxCommits } from "../types/renovate-contract.ts";

export async function renovateMarkRoute(
  request: Request,
  env: GitHubAppEnv | undefined = githubAppEnv(),
  fetcher: typeof fetch = fetch,
  now: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (env === undefined) return json(500, { error: "Not configured" });
  try {
    const caller = await renovateCaller(request, fetcher, now);
    const body = await jsonBody(request);
    if (!isMarkBody(body))
      return json(400, {
        error: `Expected {"commits": [...]} with at most ${maxCommits} full SHAs`,
      });
    if (body.commits.length === 0)
      return json(200, { marked: [], rejected: [] });
    const { github, repository } = await repositoryInstallation(
      appJwt(env.appId, env.privateKey, now),
      caller,
      fetcher,
    );
    const marked = await mark(
      {
        reader: new GitHubCommitReader(github, repository, env.appId),
        reporter: new GitHubReporter(github, repository),
      },
      body.commits,
    );
    return json(marked.rejected.length === 0 ? 200 : 422, marked);
  } catch (error) {
    const { status, message } = errorReply(error, console.error);
    return json(status, { error: message });
  }
}

export async function POST(request: Request): Promise<Response> {
  return renovateMarkRoute(request);
}

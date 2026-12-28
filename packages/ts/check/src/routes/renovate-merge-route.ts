// POST /api/renovate/merge: Renovate's workflow on main asks, with its OIDC
// token, for a renovate/batch commit that passed Check to become main.
import {
  githubAppEnv,
  type GitHubAppEnv,
} from "@quantile-co/factory-config/adapters/web-env.ts";
import {
  appJwt,
  repositoryInstallation,
} from "@quantile-co/factory-github/adapters/github-client.ts";
import { errorReply, json } from "../adapters/error-response.ts";
import { GitHubBranchUpdater } from "../adapters/github-branch-updater.ts";
import { GitHubCommitReader } from "../adapters/github-commit-reader.ts";
import { GitHubReporter } from "../adapters/github-reporter.ts";
import { jsonBody, renovateCaller } from "../adapters/oidc-caller.ts";
import { merge } from "../services/merge.ts";
import { isMergeBody } from "../types/renovate-contract.ts";

export async function renovateMergeRoute(
  request: Request,
  env: GitHubAppEnv | undefined = githubAppEnv(),
  fetcher: typeof fetch = fetch,
  now: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (env === undefined) return json(500, { error: "Not configured" });
  try {
    const caller = await renovateCaller(request, fetcher, now);
    const body = await jsonBody(request);
    if (!isMergeBody(body))
      return json(400, { error: 'Expected {"sha": "..."} with a full SHA' });
    const { github, repository } = await repositoryInstallation(
      appJwt(env.appId, env.privateKey, now),
      caller,
      fetcher,
    );
    const merged = await merge(
      {
        reader: new GitHubCommitReader(github, repository, env.appId),
        reporter: new GitHubReporter(github, repository),
        updater: new GitHubBranchUpdater(github, repository),
      },
      body.sha,
    );
    // Main moved, so the workflow rebases the batch and asks again.
    return merged.merged
      ? json(200, { merged: body.sha })
      : json(409, { error: merged.reason });
  } catch (error) {
    const { status, message } = errorReply(error, console.error);
    return json(status, { error: message });
  }
}

export async function POST(request: Request): Promise<Response> {
  return renovateMergeRoute(request);
}

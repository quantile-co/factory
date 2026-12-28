// `factory-worker audit code-quality`: keep one issue tracking the
// repository's open Code Quality findings. The nightly Audit workflow runs
// it with the job's token.
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { githubIdentity } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { GitHubQualityTracker } from "../adapters/github-quality-tracker.ts";
import { sync } from "../services/sync.ts";

export async function codeQualityJob(
  env: WorkflowEnv = workflowEnv(),
): Promise<void> {
  const { repository } = githubIdentity(env.environment);
  const result = await sync(
    {
      tracker: new GitHubQualityTracker({
        api: env.githubApi,
        token: env.githubToken,
        repository,
      }),
    },
    `${env.githubServer.replace(/\/$/u, "")}/${repository}/security`,
  );
  console.log(`Code Quality tracking issue: ${result}`);
}

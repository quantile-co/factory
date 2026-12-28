// `factory-worker renovate`: run Renovate, have Check run on each update
// branch, and have the factory app fast-forward main to what passes. The
// workflow built Renovate's pinned command line into the runner's temporary
// directory. The job fails if an update fails Check alone, or the factory
// app refuses a batch that passed.
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { githubIdentity } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { GitHubRepositoryGateway } from "../adapters/github-repository-gateway.ts";
import { HttpFactoryApp } from "../adapters/http-factory-app.ts";
import { RenovateUpgrader } from "../adapters/renovate-upgrader.ts";
import { run } from "../services/run.ts";

export async function renovateJob(
  env: WorkflowEnv = workflowEnv(),
): Promise<void> {
  const identity = githubIdentity(env.environment);
  const wait = async (milliseconds: number): Promise<void> => {
    await delay(milliseconds);
  };
  const passed = await run({
    upgrader: new RenovateUpgrader({
      renovate: join(env.temp, "renovate/bin/renovate"),
      directory: env.temp,
      environment: env.scriptEnvironment,
    }),
    gateway: new GitHubRepositoryGateway({
      api: env.githubApi,
      server: env.githubServer,
      token: env.githubToken,
      repository: identity.repository,
    }),
    factoryApp: new HttpFactoryApp({ token: identity.token, wait }),
    wait,
    log: console.log,
  });
  if (!passed)
    throw new AppError(
      "failed",
      "Renovate left updates that do not pass Check; see the errors above",
    );
}

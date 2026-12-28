// `factory-worker check`: the repository's `pnpm run check` with the
// workflow caches attached. The job holds no OIDC token: on main it leaves
// what it built and used for the Sign job.
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { jobCaches } from "@quantile-co/factory-caches/adapters/workflow-caches.ts";
import { run } from "@quantile-co/factory-caches/services/run.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { withWork } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";

export async function checkJob(
  env: WorkflowEnv = workflowEnv(),
  signal?: AbortSignal,
): Promise<void> {
  await withWork(env.temp, async (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    const workflow = {
      env,
      runner,
      nsc,
      artifacts: new NamespaceArtifactStore(nsc),
    };
    await run(
      { runner, ...jobCaches(workflow), log: console.log },
      async (jobEnv) => runner.script("check", jobEnv, signal),
      signal,
    );
  });
}

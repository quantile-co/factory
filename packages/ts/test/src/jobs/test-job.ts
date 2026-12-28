// `factory-worker test`: the repository's `pnpm run test` with the workflow
// caches attached. The job holds no OIDC token: on main it leaves what it
// built and used for the Sign job.
import { runWorkflow } from "@quantile-co/factory-caches/adapters/workflow-caches.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";

export async function testJob(
  env: WorkflowEnv = workflowEnv(),
  signal?: AbortSignal,
): Promise<void> {
  await runWorkflow(
    env,
    async (jobEnv, runner) => runner.script("test", jobEnv, signal),
    signal,
  );
}

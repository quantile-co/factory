// `factory-worker test mutation` and `factory-worker audit mutation`: one of
// the repository's mutation tasks with the workflow caches attached. Like
// the test job it holds no OIDC token. It leaves nothing for a Sign job: it
// builds nothing the test job does not.
import { runWorkflow } from "@quantile-co/factory-caches/adapters/workflow-caches.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";

/**
 * test:unit:mutation changes types, services and utils and runs the unit
 * tests, in a few minutes. test:mutation is every mutation run, which takes
 * most of an hour and runs in a sandbox.
 */
export type MutationTask = "test:unit:mutation" | "test:mutation";

export async function mutationJob(
  task: MutationTask,
  env: WorkflowEnv = workflowEnv(),
  signal?: AbortSignal,
): Promise<void> {
  await runWorkflow(
    env,
    async (jobEnv, runner) => runner.script(task, jobEnv, signal),
    signal,
  );
}

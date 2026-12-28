// `factory-worker build`: run the tests, then write what the Push jobs push.
// The job holds no OIDC token: on main the output goes into the unsigned
// file Sign checks, signs and passes to the Push jobs; elsewhere it stays in
// dist/build.
import { join } from "node:path";
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { jobCaches } from "@quantile-co/factory-caches/adapters/workflow-caches.ts";
import { run } from "@quantile-co/factory-caches/services/run.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { withWork } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import { ProcessPackager } from "../adapters/process-packager.ts";
import { build } from "../services/build.ts";
import { parseBuildArguments } from "../types/build-options.ts";

export async function buildJob(
  args: readonly string[],
  env: WorkflowEnv = workflowEnv(),
  signal?: AbortSignal,
): Promise<void> {
  const asked = parseBuildArguments(args);
  await withWork(env.temp, async (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    const workflow = {
      env,
      runner,
      nsc,
      artifacts: new NamespaceArtifactStore(nsc),
    };
    const root = runner.identity.workspace;
    await run(
      { runner, ...jobCaches(workflow), log: console.log },
      async (jobEnv) => {
        await runner.script("test", jobEnv, signal);
        await build(
          {
            packager: new ProcessPackager(root, runner.execute),
            log: console.log,
          },
          {
            ...asked,
            root,
            output:
              env.unsignedDir === ""
                ? join(root, "dist/build")
                : join(env.unsignedDir, "push"),
          },
          signal,
        );
      },
      signal,
    );
  });
}

// `factory-worker build sign`: the caches' Sign, then what the Push jobs
// push. Build's job leaves those files under push/ in the unsigned file.
// Sign copies each into the signed area, which only Sign writes, and passes
// the Push jobs each file's SHA-256 as a job output; they check every
// download against it.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { writeSigned } from "@quantile-co/factory-artifacts/adapters/signed-artifact.ts";
import { signCaches } from "@quantile-co/factory-caches/jobs/sign-job.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { withWork } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import { pushableKey, registryKinds } from "../types/pushable.ts";

// A directory's entries, sorted; none for a missing directory.
function entries(directory: string): string[] {
  try {
    return readdirSync(directory).sort();
  } catch {
    return [];
  }
}

export async function signJob(env: WorkflowEnv = workflowEnv()): Promise<void> {
  await withWork(env.temp, async (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    const artifacts = new NamespaceArtifactStore(nsc);
    const unsigned = await signCaches({ env, runner, nsc, artifacts });
    const directory = join(unsigned, "push");
    const files: Record<string, string> = {};
    for (const kind of registryKinds)
      for (const name of entries(join(directory, kind)))
        files[pushableKey(kind, name)] = join(directory, kind, name);
    if (Object.keys(files).length === 0) return;
    const { repository, commit } = runner.identity;
    const hashes = writeSigned(artifacts, repository, commit, files);
    runner.output("push", JSON.stringify(hashes));
    console.log(`Passed ${Object.keys(hashes).join(", ")} to the Push jobs.`);
  });
}

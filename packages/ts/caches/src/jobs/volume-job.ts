// `factory-worker <workflow> volume [nix]`: the volume check, which runs
// before anything reads the caches. `nix` checks the volume's /nix with the
// static nix the workflow fetched; without it, the pnpm store and Turbo's
// cache are checked against main's signed manifest.
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { withWork } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import { storedManifest, volumeCaches } from "../adapters/workflow-caches.ts";
import { verify } from "../services/verify.ts";

export async function volumeJob(
  args: readonly string[],
  env: WorkflowEnv = workflowEnv(),
): Promise<void> {
  const command = args.join(" ");
  if (command !== "" && command !== "nix")
    throw new Error("Usage: volume [nix]");
  const nix = command === "nix";
  await withWork(env.temp, (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    const workflow = {
      env,
      runner,
      nsc,
      artifacts: new NamespaceArtifactStore(nsc),
    };
    verify({
      caches: volumeCaches(workflow, nix),
      manifest: nix ? undefined : storedManifest(workflow),
      log: console.log,
    });
  });
}

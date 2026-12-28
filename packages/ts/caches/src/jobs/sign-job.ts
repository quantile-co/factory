// `factory-worker <workflow> sign`: main's Sign job for every workflow whose
// job runs repository code. It fetches that job's unsigned file and checks
// it against the SHA-256 the job passed, then signs and pushes what it
// holds. It holds the job's GitHub OIDC token and never checks out or runs
// repository code.
import { join } from "node:path";
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { readUnsigned } from "@quantile-co/factory-artifacts/adapters/unsigned-artifact.ts";
import {
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { withWork } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import { NamespaceTurboRemote } from "../adapters/namespace-turbo-remote.ts";
import { published } from "../adapters/nix-cache.ts";
import { NixSigner } from "../adapters/nix-signer.ts";
import { NodeVolume } from "../adapters/node-volume.ts";
import {
  binaryCache,
  storedManifest,
  substituters,
  type Workflow,
} from "../adapters/workflow-caches.ts";
import { sign } from "../services/sign.ts";

/**
 * Sign the caches of `workflow`'s run; returns the directory the unsigned
 * file was unpacked into, which Build's Sign reads what the Push jobs push
 * from.
 */
export async function signCaches(workflow: Workflow): Promise<string> {
  const { env, runner, nsc, artifacts } = workflow;
  const unsigned = join(runner.work, "unpacked");
  const { repository, run } = runner.identity;
  readUnsigned(
    artifacts,
    { repository, run, sha256: env.unsignedSha256 },
    unsigned,
    runner.work,
  );
  const manifest = storedManifest(workflow);
  const caches = substituters(workflow);
  await sign(
    {
      runner,
      volume: new NodeVolume(),
      binaryCache: binaryCache(workflow),
      published: async (hashes) => published(hashes, caches),
      turboRemote: new NamespaceTurboRemote(nsc),
      publicKey: env.publicKey,
      signingVaultObject: env.signingVaultObject,
      signer: (secret) => new NixSigner(secret, env.publicKey),
      readManifest: manifest.read,
      writeManifest: manifest.write,
      destination: env.nixCache,
      log: console.log,
    },
    unsigned,
  );
  return unsigned;
}

export async function signJob(env: WorkflowEnv = workflowEnv()): Promise<void> {
  await withWork(env.temp, async (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    await signCaches({
      env,
      runner,
      nsc,
      artifacts: new NamespaceArtifactStore(nsc),
    });
  });
}

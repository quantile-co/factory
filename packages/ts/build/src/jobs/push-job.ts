// `factory-worker build push npm|vcr|ghcr`: push what Sign passed to an
// outside registry. The job holds the repository's OIDC token, runs with
// pinned tools, and never checks out or runs repository code.
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { readSigned } from "@quantile-co/factory-artifacts/adapters/signed-artifact.ts";
import type { ArtifactStore } from "@quantile-co/factory-artifacts/services/artifact-store.ts";
import {
  npmPackages,
  required,
  type WorkflowEnv,
  workflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import {
  requireSignedCommit,
  withWork,
} from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import type { Runner } from "@quantile-co/factory-runner/services/runner.ts";
import { GhcrRegistry } from "../adapters/ghcr-registry.ts";
import { NpmRegistry } from "../adapters/npm-registry.ts";
import { VcrRegistry } from "../adapters/vcr-registry.ts";
import { push } from "../services/push.ts";
import type { Registry } from "../services/registry.ts";
import { pushableKey, type RegistryKind } from "../types/pushable.ts";

function registry(
  kind: RegistryKind,
  env: WorkflowEnv,
  runner: Runner,
): Registry {
  const { work, identity } = runner;
  if (kind === "npm")
    return new NpmRegistry({
      npm: required(env, "npm"),
      packages: npmPackages(env),
      work,
      environment: env.environment,
    });
  const skopeo = {
    skopeo: required(env, "skopeo"),
    work,
    environment: env.scriptEnvironment,
  };
  return kind === "vcr"
    ? new VcrRegistry({
        ...skopeo,
        team: {
          id: required(env, "vercelTeamId"),
          slug: required(env, "vercelTeamSlug"),
        },
        project: required(env, "vercelProject"),
        token: async () => identity.token(),
      })
    : new GhcrRegistry({
        ...skopeo,
        owner: identity.owner,
        token: required(env, "githubToken"),
      });
}

export async function pushJob(
  kind: RegistryKind,
  env: WorkflowEnv = workflowEnv(),
): Promise<void> {
  await withWork(env.temp, async (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    const { repository, commit } = runner.identity;
    const store = new NamespaceArtifactStore(nsc);
    // npm's job reads Sign's output only with what its trust relationship
    // grants; the others read it with the runner's own Namespace identity.
    let artifacts: Promise<ArtifactStore> | undefined;
    await push(
      {
        runner,
        registry: registry(kind, env, runner),
        requireSignedCommit:
          kind === "vcr"
            ? undefined
            : async () =>
                requireSignedCommit(
                  env.githubApi,
                  env.githubToken,
                  repository,
                  commit,
                ),
        fetch: async ({ name, sha256 }) => {
          artifacts ??= (async () =>
            kind === "npm"
              ? store.as(await runner.login("namespace-push-npm"))
              : store)();
          return readSigned(
            await artifacts,
            repository,
            commit,
            pushableKey(kind, name),
            sha256,
            work,
          );
        },
        log: console.log,
      },
      kind,
      env.pushHashes,
    );
  });
}

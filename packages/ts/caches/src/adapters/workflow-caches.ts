// The caches of one workflow job, built from what the workflow passes
// Worker. Check, Test, Build and Renovate run their script with them; the
// volume and Sign jobs check and sign them.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { writeUnsigned } from "@quantile-co/factory-artifacts/adapters/unsigned-artifact.ts";
import type { ArtifactStore } from "@quantile-co/factory-artifacts/services/artifact-store.ts";
import { manifestKey } from "@quantile-co/factory-artifacts/types/artifact-key.ts";
import {
  required,
  type WorkflowEnv,
} from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { withWork } from "@quantile-co/factory-runner/adapters/github-actions.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import type { Runner } from "@quantile-co/factory-runner/services/runner.ts";
import type { Command } from "@quantile-co/factory-runner/types/execution.ts";
import type { BinaryCache } from "../services/binary-cache.ts";
import type { Cache } from "../services/cache.ts";
import { type RunDeps, run } from "../services/run.ts";
import type { SignedManifest } from "../services/verify.ts";
import { CachixBinaryCache, cachixUrl } from "./cachix-binary-cache.ts";
import { NamespaceBinaryCache } from "./namespace-binary-cache.ts";
import { NamespaceTurboRemote } from "./namespace-turbo-remote.ts";
import { NixCache } from "./nix-cache.ts";
import { NixVerifier } from "./nix-signer.ts";
import { type NixcacheProcess, startNixcache } from "./nixcache-proxy.ts";
import { locations, remove } from "./node-volume.ts";
import { PnpmCache } from "./pnpm-cache.ts";
import { TurboCache } from "./turbo-cache.ts";

/** One workflow job: its settings and where it runs. */
export interface Workflow {
  readonly env: WorkflowEnv;
  readonly runner: Runner;
  /** The Namespace CLI, with the runner's own Namespace identity. */
  readonly nsc: Command;
  readonly artifacts: ArtifactStore;
}

// Public repositories read and push Nix paths at Cachix; the owner's cache
// unless the workflow names another.
function cachixCache({ env, runner }: Workflow): string {
  return env.cachixCache === "" ? runner.identity.owner : env.cachixCache;
}

/** The binary caches whose paths nobody pushes again. */
export function substituters(workflow: Workflow): string[] {
  return ["https://cache.nixos.org", cachixUrl(cachixCache(workflow))];
}

// nixcache keeps its config and temporary files in the job's directory.
function nixcache({ env, runner }: Workflow, name: string): NixcacheProcess {
  return {
    nixcache: env.nixcache,
    persisted: env.cachePath,
    directory: join(runner.work, name),
    environment: {
      ...env.scriptEnvironment,
      XDG_CONFIG_HOME: runner.work,
      TMPDIR: runner.work,
    },
  };
}

function nixCache(workflow: Workflow): NixCache {
  const { env, runner } = workflow;
  return new NixCache({
    root: "/",
    nix: join(env.runnerTemp, "nix-static"),
    trustedKeys: env.trustedKeys,
    work: runner.work,
    // Private repositories also read the Namespace Nix cache.
    substituter:
      env.nixCache === "namespace"
        ? {
            start: async (signal) =>
              startNixcache(nixcache(workflow, "nixcache"), signal),
            publicKey: env.publicKey,
          }
        : undefined,
    unsigned: env.unsignedDir === "" ? "" : join(env.unsignedDir, "nix"),
    substituters: substituters(workflow),
    execute: runner.execute,
  });
}

// The pnpm store, if the job's environment names one, then Turbo's cache.
function manifestCaches(workflow: Workflow): Cache[] {
  const { env, runner, nsc } = workflow;
  const where = locations(env.pnpmStore, runner.identity.workspace);
  return [
    ...(where.pnpmStore === undefined
      ? []
      : [new PnpmCache(where.pnpmStore, where.lockfile)]),
    new TurboCache({
      cache: where.turboCache,
      runs: where.turboRuns,
      remote: new NamespaceTurboRemote(nsc),
      publicKey: env.publicKey,
      unsigned: env.unsignedDir === "" ? "" : join(env.unsignedDir, "turbo"),
      mask: runner.mask,
    }),
  ];
}

/**
 * What the caches' `run` attaches to a job's script. A workflow that names
 * no Nix cache runs its script without caches. On main, where the workflow
 * names an unsigned directory, the job leaves what it built and used there
 * and uploads it as the run's unsigned file.
 */
export function jobCaches(
  workflow: Workflow,
): Pick<RunDeps, "caches" | "leave"> {
  const { env, runner, artifacts } = workflow;
  if (env.nixCache === "") return { caches: [] };
  const caches = [nixCache(workflow), ...manifestCaches(workflow)];
  if (env.unsignedDir === "") return { caches };
  return {
    caches,
    leave: (report) => {
      mkdirSync(env.unsignedDir, { recursive: true });
      writeFileSync(
        join(env.unsignedDir, "report.json"),
        JSON.stringify(report),
      );
      const { repository, run } = runner.identity;
      return writeUnsigned(
        artifacts,
        repository,
        run,
        env.unsignedDir,
        runner.work,
      );
    },
  };
}

/**
 * Run `job` as a workflow job that runs repository code: in a private work
 * directory, on the Namespace runner, with the workflow caches attached.
 */
export async function runWorkflow<T>(
  env: WorkflowEnv,
  job: (jobEnv: NodeJS.ProcessEnv, runner: Runner) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return withWork(env.temp, async (work) => {
    const { runner, nsc } = namespaceRunner(env, work);
    const artifacts = new NamespaceArtifactStore(nsc);
    const caches = jobCaches({ env, runner, nsc, artifacts });
    return run(
      { runner, ...caches, log: console.log },
      async (jobEnv) => job(jobEnv, runner),
      signal,
    );
  });
}

/** The volume check's caches: `/nix` alone, or the ones the manifest lists. */
export function volumeCaches(workflow: Workflow, nix: boolean): Cache[] {
  return nix ? [nixCache(workflow)] : manifestCaches(workflow);
}

/** The repository's cache manifest in the signed area, which only Sign writes. */
export function storedManifest(workflow: Workflow): SignedManifest & {
  readonly write: (text: string) => void;
} {
  const { env, runner, artifacts } = workflow;
  const { repository } = runner.identity;
  return {
    repository,
    read: () => {
      const work = mkdtempSync(join(runner.work, "manifest-"));
      try {
        const file = join(work, "cache.json");
        return artifacts.download("signed", manifestKey(repository), file)
          ? readFileSync(file, "utf8")
          : undefined;
      } finally {
        remove(work);
      }
    },
    verifier: () => new NixVerifier(env.publicKey),
    write: (text) => {
      const file = join(runner.work, "cache.json");
      writeFileSync(file, text);
      artifacts.upload("signed", manifestKey(repository), file);
    },
  };
}

/** Where Sign pushes Nix paths: the Namespace Nix cache, or else Cachix. */
export function binaryCache(workflow: Workflow): BinaryCache {
  const { env, runner } = workflow;
  return env.nixCache === "namespace"
    ? new NamespaceBinaryCache(nixcache(workflow, "nixcache-push"))
    : new CachixBinaryCache(cachixCache(workflow), async () =>
        (await runner.login("namespace-cachix")).reveal(
          required(env, "cachixVaultObject"),
        ),
      );
}

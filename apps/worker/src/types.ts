// What index.ts hands each feature: the runner, the stores and the job's
// settings, built from the job's environment. Features read no environment
// variables; index.ts is the only file that knows their names.
import type { ArtifactStore } from "@quantile-co/factory-shared/server/artifact/types";
import type {
  NixCache,
  TurboCache,
} from "@quantile-co/factory-shared/server/cache/types";
import type { Locations } from "@quantile-co/factory-shared/server/cache/volume";
import type { Registry } from "@quantile-co/factory-shared/server/registry/types";
import type { Runner } from "@quantile-co/factory-shared/server/runner/types";

/** The workflow caches and what Sign needs to sign them. */
export interface Caches {
  /** Where Sign pushes Nix outputs; empty runs the script without caches. */
  readonly provider: "" | "cachix" | "namespace";
  /** The cache public key every reader checks signatures against. */
  readonly publicKey: string;
  /** The keys the volume's /nix check trusts, space-separated. */
  readonly trustedKeys: string;
  /** The static nix the workflow fetched for the /nix check. */
  readonly staticNix: string;
  /** On main, where the job leaves what it built for Sign; empty elsewhere. */
  readonly unsigned: string;
  /** The SHA-256 of the unsigned file, for Sign. */
  readonly unsignedSha256: string;
  /** The Vault object that holds the cache signing key. */
  readonly signingVaultObject: string;
  readonly locations: Locations;
  /** Binary caches that already serve paths, so nobody pushes them again. */
  readonly substituters: readonly string[];
  readonly turbo: (duration: string) => TurboCache;
  /** Start a local substituter for the Namespace Nix cache. */
  readonly startNix: (
    signal?: AbortSignal,
  ) => Promise<{ url: string; stop: () => Promise<void> }>;
  /** The Nix cache Sign pushes to. */
  readonly nix: () => NixCache;
}

export type RegistryKind = "npm" | "vcr" | "ghcr";

export interface Context {
  readonly args: readonly string[];
  readonly signal: AbortSignal;
  readonly runner: Runner;
  readonly artifacts: ArtifactStore;
  readonly caches: Caches;
  /** GitHub's REST API and web origins, and the job token. */
  readonly github: {
    readonly api: string;
    readonly server: string;
    readonly token: string;
  };
  /** What Sign handed Build's Push jobs: its job output, a JSON object. */
  readonly pushHashes: string;
  readonly registry: (kind: RegistryKind) => Registry;
  /** The runner's temporary directory, where workflow steps leave files. */
  readonly temp: string;
  /** The job's environment, for programs Worker runs as they are, such as Renovate. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

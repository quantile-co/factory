// What Worker's features and steps need from the job host and the runner
// provider. adapters/github.ts implements Identity for GitHub Actions and
// adapters/namespace.ts implements Runner for Namespace; only the feature
// entry points choose an implementation.
import type { TurboCache } from "./cache/turbo.ts";

/** Who this job is: the job host's short-lived OIDC tokens. */
export interface Identity {
  /** A token for `audience`, or for the host's default audience. */
  readonly token: (audience?: string) => Promise<string>;
}

/** Namespace's two artifact areas: any job writes `unsigned`, only Sign writes `signed`. */
export type Area = "unsigned" | "signed";
/**
 * What jobs need from the runner provider. namespace.ts implements it for
 * Namespace; another provider would implement the same interface.
 */
export interface Runner {
  /** Copy `path` in `area` to `file`; false if there is no such blob. */
  readonly download: (area: Area, path: string, file: string) => boolean;
  /** Store `file` at `path` in `area`, deleted after `expires`, such as 24h. */
  readonly upload: (
    area: Area,
    path: string,
    file: string,
    expires?: string,
  ) => void;
  /** A short-lived token for the provider's Turbo cache. */
  readonly turbo: (duration: string) => TurboCache;
  /** Act with what `audience`'s trust relationship grants this job's OIDC token. */
  readonly login: (audience: string) => Promise<Runner>;
  /** A secret the provider stores, such as the cache signing key; needs login. */
  readonly reveal: (object: string) => string;
  /** Start a local proxy for the provider's Nix cache; returns its URL and stop. */
  readonly startNixCache: (
    directory: string,
    signal?: AbortSignal,
  ) => Promise<{ url: string; stop: () => Promise<void> }>;
  /** Upload NARs from `directory` and signed narinfos to the provider's Nix cache. */
  readonly pushNix: (
    directory: string,
    paths: readonly {
      readonly nar: string;
      readonly narinfo: string;
      readonly text: string;
    }[],
  ) => Promise<void>;
}

/** How steps and features run a program; steps/task.ts supplies processRunner. */
export interface Execution {
  readonly input?: string;
  /** Working directory; defaults to this process's. */
  readonly cwd?: string;
  readonly logFile?: string;
  readonly append?: boolean;
  readonly signal?: AbortSignal;
  /** Forward diagnostics to this process's stderr when there is no log file. */
  readonly inheritStderr?: boolean;
}
export type Execute = (
  program: string,
  args: readonly string[],
  execution?: Execution,
) => Promise<string>;

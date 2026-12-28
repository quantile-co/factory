// One local cache of a job: the Nix store, the pnpm store or Turbo's cache.
// Any branch can write the volume they live on, so a job checks each one
// before reading it, and on main reports what it used for Sign to sign.
import type { Hook } from "@quantile-co/factory-runner/types/hook.ts";
import type { Manifest, Report } from "../types/manifest.ts";

/** What main's job used from one cache. */
export interface Used {
  /** Its part of the report Sign signs into the manifest. */
  readonly report: Partial<Report>;
  /** What it leaves for Sign, for the job log, such as `3 pnpm rows`. */
  readonly message: string;
}

export interface Cache {
  /**
   * Before a job: keep only what `manifest` lists or what proves its own
   * content, and say what was kept and deleted.
   */
  readonly verify: (manifest: Manifest | undefined) => string;
  /** What the cache needs around the job's command, such as a proxy. */
  readonly hooks: () => readonly Hook[];
  /** After main's job: what the command used and built. */
  readonly report: (signal?: AbortSignal) => Promise<Used>;
}

// The volume check, run before anything reads the caches. Any branch can
// write the repository's cache volume, so every job that mounts it keeps
// only what main's signed manifest names or what matches its own content
// hash. On main, the job that runs repository code reports what it used for
// its Sign job.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPnpm, pnpmReport } from "./pnpm.ts";
import { checkTurbo, turboReport } from "./turbo.ts";
import type { Entries, Manifest, Report } from "./types.ts";

export interface Locations {
  readonly pnpmStore?: string;
  readonly lockfile: string;
  readonly turboCache: string;
  readonly turboRuns: string;
}
/** Where jobs keep each cache, from the job's environment, which sets the pnpm store. */
export function locations(
  env: Readonly<NodeJS.ProcessEnv>,
  root: string,
): Locations {
  const set = (value: string | undefined) =>
    value === undefined || value === "" ? undefined : value;
  return {
    pnpmStore: set(env.pnpm_config_store_dir),
    lockfile: join(root, "pnpm-lock.yaml"),
    turboCache: join(root, ".turbo", "cache"),
    turboRuns: join(root, ".turbo", "runs"),
  };
}
/** What main's job used from each cache, for its Sign job. */
export function report(where: Locations): Report {
  let lockfile = "";
  try {
    lockfile = readFileSync(where.lockfile, "utf8");
  } catch {
    /* No lockfile, so no pnpm rows. */
  }
  return {
    pnpm:
      where.pnpmStore === undefined
        ? {}
        : pnpmReport(where.pnpmStore, lockfile),
    turbo: turboReport(where.turboCache, where.turboRuns),
  };
}
/**
 * Check the volume's caches against `manifest`, main's signed manifest if it
 * could be fetched and verified, else empty them. Returns what it kept and
 * deleted.
 */
export function checkVolume(
  where: Locations,
  manifest: Manifest | undefined,
): string {
  const turbo: Entries = {};
  for (const entry of Object.values(manifest?.sections ?? {}))
    Object.assign(turbo, entry.turbo);
  const lines = [
    manifest === undefined
      ? "No cache manifest that main signed for this repository; emptying the caches."
      : "Checking the caches against main's signed manifest.",
  ];
  if (where.pnpmStore !== undefined) {
    const result = checkPnpm(where.pnpmStore, manifest?.pnpm ?? {});
    lines.push(
      `pnpm: kept ${result.rows} listed index rows; deleted ${result.deletedFiles} store files.`,
    );
  }
  const turboResult = checkTurbo(where.turboCache, turbo);
  lines.push(
    `Turbo: kept ${turboResult.kept} entries, deleted ${turboResult.deleted}.`,
  );
  return lines.join("\n");
}

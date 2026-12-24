// The volume check, run before anything reads the caches. Any branch can
// write the repository's cache volume, so every job that mounts it keeps
// only what main's signed manifest names or what matches its own content
// hash, and Go modules that match go.sum. On main, the job that runs
// repository code reports what it used for its Sign job.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkGo, goReport, goSums } from "./go.ts";
import { checkPnpm, pnpmReport } from "./pnpm.ts";
import { checkTurbo, turboReport } from "./turbo.ts";
import type { Entries, Manifest, Report } from "./types.ts";
import { checkUv, uvReport } from "./uv.ts";

export interface Locations {
  readonly pnpmStore?: string;
  readonly lockfile: string;
  readonly turboCache: string;
  readonly turboRuns: string;
  readonly gocache?: string;
  readonly modcache?: string;
  readonly uvCache?: string;
}
/**
 * Where jobs keep each cache, from the job's environment. The workflow sets the pnpm store, and
 * GOCACHE and GOMODCACHE only when the volume holds Go's caches, and
 * UV_CACHE_DIR only when it holds uv's.
 */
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
    gocache: set(env.GOCACHE),
    modcache: set(env.GOMODCACHE),
    uvCache: set(env.UV_CACHE_DIR),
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
    go: where.gocache === undefined ? {} : goReport(where.gocache),
    uv: where.uvCache === undefined ? {} : uvReport(where.uvCache),
  };
}
/** Check every cache on the volume against `manifest`, or empty them all. */
export function checkCaches(
  where: Locations,
  manifest: Manifest | undefined,
  sumTexts: readonly string[],
): string {
  const turbo: Entries = {};
  const go: Entries = {};
  const uv: Entries = {};
  for (const entry of Object.values(manifest?.sections ?? {})) {
    Object.assign(turbo, entry.turbo);
    Object.assign(go, entry.go);
    Object.assign(uv, entry.uv);
  }
  const lines: string[] = [];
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
  if (where.gocache !== undefined && where.modcache !== undefined) {
    const result = checkGo(where.gocache, where.modcache, go, goSums(sumTexts));
    lines.push(`Go: deleted ${result.deleted} cache entries.`);
  }
  if (where.uvCache !== undefined) {
    const result = checkUv(where.uvCache, uv);
    lines.push(`uv: kept ${result.kept} entries, deleted ${result.deleted}.`);
  }
  return lines.join("\n");
}

/**
 * Check the volume's caches against `manifest`, main's signed manifest if it
 * could be fetched and verified, else empty them. The checkout at `root`
 * supplies go.sum. Returns what it kept and deleted.
 */
export function checkVolume(
  where: Locations,
  manifest: Manifest | undefined,
  root: string,
): string {
  const sums = execFileSync(
    "git",
    ["ls-files", "-z", "--", ":(glob)**/go.sum", ":(glob)**/go.work.sum"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean)
    .map((file) => readFileSync(join(root, file), "utf8"));
  return [
    manifest === undefined
      ? "No cache manifest that main signed for this repository; emptying the caches."
      : "Checking the caches against main's signed manifest.",
    checkCaches(where, manifest, sums),
  ].join("\n");
}

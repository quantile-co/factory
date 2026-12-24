// The volume check, run with the pinned Node before anything reads the
// caches. Any branch can write the repository's cache volume, so every job
// that mounts it keeps only what main's signed list names or what matches
// its own content hash, and Go modules that match go.sum. On main, the code
// job reports what it used for its Sign job.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkGo, goReport, goSums } from "../cache/go.ts";
import {
  type CacheList,
  type Entries,
  type Report,
  verifyList,
} from "../cache/manifest.ts";
import { checkPnpm, pnpmReport } from "../cache/pnpm.ts";
import { checkTurbo, turboReport } from "../cache/turbo.ts";
import { checkUv, uvReport } from "../cache/uv.ts";
import type { Runner } from "../types.ts";

interface Locations {
  readonly pnpmStore?: string;
  readonly lockfile: string;
  readonly turboCache: string;
  readonly turboRuns: string;
  readonly gocache?: string;
  readonly modcache?: string;
  readonly uvCache?: string;
}
/**
 * Where the code jobs keep each cache. The workflow sets the pnpm store, and
 * GOCACHE and GOMODCACHE only when the volume holds Go's caches, and
 * UV_CACHE_DIR only when it holds uv's.
 */
export function locations(env: NodeJS.ProcessEnv, root: string): Locations {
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
/** What main's code job used, for its Sign job. */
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
/** Check every cache on the volume against `list`, or empty them all. */
export function checkCaches(
  where: Locations,
  list: CacheList | undefined,
  sumTexts: readonly string[],
): string {
  const turbo: Entries = {};
  const go: Entries = {};
  const uv: Entries = {};
  for (const entry of Object.values(list?.sections ?? {})) {
    Object.assign(turbo, entry.turbo);
    Object.assign(go, entry.go);
    Object.assign(uv, entry.uv);
  }
  const lines: string[] = [];
  if (where.pnpmStore !== undefined) {
    const result = checkPnpm(where.pnpmStore, list?.pnpm ?? {});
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

/** `<repository name>/cache.json` in the signed area. */
export function listPath(repository: string): string {
  const name = repository.split("/")[1] ?? "";
  if (!/^[\w.-]+$/.test(name)) throw new Error("Invalid GITHUB_REPOSITORY");
  return `${name}/cache.json`;
}
/**
 * Main's signed list, or undefined if there is none or it isn't validly
 * signed. Any other download failure throws, so Sign never drops other
 * workflows' sections because of a network error.
 */
export function downloadList(
  runner: Runner,
  repository: string,
  publicKey: string,
): CacheList | undefined {
  const work = mkdtempSync(join(tmpdir(), "quantile-factory-cache-"));
  try {
    const file = join(work, "cache.json");
    if (!runner.download("signed", listPath(repository), file))
      return undefined;
    return verifyList(readFileSync(file, "utf8"), repository, publicKey);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The volume check, run with the pinned Node before anything reads the
 * caches. The job's checkout supplies go.sum. If the list can't be fetched
 * or verified, it empties the caches rather than fail the job.
 */
export function checkVolume(runner: Runner, env: NodeJS.ProcessEnv): void {
  const repository = env.GITHUB_REPOSITORY ?? "";
  const root = env.GITHUB_WORKSPACE ?? process.cwd();
  let list: CacheList | undefined;
  try {
    list = downloadList(
      runner,
      repository,
      env.QUANTILE_FACTORY_PUBLIC_KEY ?? "",
    );
  } catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
  }
  console.log(
    list === undefined
      ? "No cache list that main signed for this repository; emptying the caches."
      : "Checking the caches against main's signed list.",
  );
  const sums = execFileSync(
    "git",
    ["ls-files", "-z", "--", ":(glob)**/go.sum", ":(glob)**/go.work.sum"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean)
    .map((file) => readFileSync(join(root, file), "utf8"));
  console.log(checkCaches(locations(env, root), list, sums));
}

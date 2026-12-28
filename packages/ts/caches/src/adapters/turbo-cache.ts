// The Turbo cache on the volume and the remote one. Any branch can write
// both, so the volume check keeps only the entries main listed, and scripts
// read the remote cache through the local proxy in turbo-proxy.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hook } from "@quantile-co/factory-runner/types/hook.ts";
import type { Cache, Used } from "../services/cache.ts";
import type { TurboRemote } from "../services/turbo-remote.ts";
import { type Entries, type Manifest, turboHash } from "../types/manifest.ts";
import { entries, fileSha256, isFile, remove } from "./node-volume.ts";
import { startTurboProxy } from "./turbo-proxy.ts";

/** Turbo task hashes in the run summaries TURBO_RUN_SUMMARY wrote. */
function turboRunHashes(runs: string): string[] {
  return entries(runs)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      // Turbo's run summary lists each task's hash.
      const summary = JSON.parse(readFileSync(join(runs, name), "utf8")) as {
        tasks?: { hash?: unknown }[];
      };
      return (summary.tasks ?? []).flatMap((task) =>
        typeof task.hash === "string" ? [task.hash] : [],
      );
    });
}
/** The local cache entries of the Turbo tasks this run used. */
export function turboReport(cache: string, runs: string): Entries {
  const report: Entries = {};
  for (const hash of turboRunHashes(runs)) {
    const body = join(cache, `${hash}.tar.zst`);
    if (turboHash.test(hash) && isFile(body)) report[hash] = fileSha256(body);
  }
  return report;
}
/**
 * Keep only listed Turbo bodies. A local hit also needs `<hash>-meta.json`,
 * whose contents Turbo doesn't check, so it is rewritten rather than kept.
 */
export function checkTurbo(
  cache: string,
  listed: Readonly<Entries>,
): { kept: number; deleted: number } {
  const kept: string[] = [];
  let deleted = 0;
  for (const name of entries(cache)) {
    const path = join(cache, name);
    const hash = /^([0-9a-f]+)\.tar\.zst$/.exec(name)?.[1];
    if (
      hash !== undefined &&
      listed[hash] !== undefined &&
      isFile(path) &&
      listed[hash] === fileSha256(path)
    )
      kept.push(hash);
    else if (!/^[0-9a-f]+-meta\.json$/.test(name)) {
      remove(path);
      deleted++;
    }
  }
  for (const name of entries(cache))
    if (name.endsWith("-meta.json")) remove(join(cache, name));
  for (const hash of kept)
    writeFileSync(
      join(cache, `${hash}-meta.json`),
      JSON.stringify({ hash, duration: 0 }),
    );
  return { kept: kept.length, deleted };
}

/** What the Turbo cache of a job needs. */
export interface TurboCacheOptions {
  /** `.turbo/cache` in the checkout. */
  readonly cache: string;
  /** `.turbo/runs`, where TURBO_RUN_SUMMARY writes each run's hashes. */
  readonly runs: string;
  readonly remote: TurboRemote;
  /** The cache public key; without one, Turbo stays local. */
  readonly publicKey: string;
  /** On main, where the proxy keeps Turbo's uploads for Sign; empty elsewhere. */
  readonly unsigned: string;
  /** Keep the remote cache's token out of the job log. */
  readonly mask: (secret: string) => void;
}

/**
 * Turbo's cache: `.turbo/cache` on the volume, and the remote cache behind a
 * verifying proxy that holds its token.
 */
export class TurboCache implements Cache {
  readonly #options: TurboCacheOptions;

  constructor(options: TurboCacheOptions) {
    this.#options = options;
  }

  verify(manifest: Manifest | undefined): string {
    const listed: Entries = {};
    for (const entry of Object.values(manifest?.sections ?? {}))
      Object.assign(listed, entry.turbo);
    const result = checkTurbo(this.#options.cache, listed);
    return `Turbo: kept ${result.kept} entries, deleted ${result.deleted}.`;
  }

  hooks(): readonly Hook[] {
    const { remote, publicKey, unsigned, mask } = this.#options;
    const proxy: Hook = {
      setup: async () => {
        if (publicKey === "") return { env: { TURBO_CACHE: "local:rw" } };
        const access = remote.access("2h");
        mask(access.token);
        const started = await startTurboProxy(access, publicKey, unsigned);
        return {
          env: {
            TURBO_API: started.url,
            TURBO_TEAM: access.team,
            TURBO_TOKEN: "local-proxy",
            // On main, a job reads only the remote cache, whose artifacts the
            // proxy verifies; the local cache on the shared volume is unverified.
            TURBO_CACHE:
              unsigned === "" ? "local:rw,remote:r" : "local:w,remote:rw",
          },
          teardown: started.close,
        };
      },
    };
    // On main, Turbo records each script's hashes for the report.
    return unsigned === ""
      ? [proxy]
      : [
          proxy,
          { setup: async () => ({ env: { TURBO_RUN_SUMMARY: "true" } }) },
        ];
  }

  async report(): Promise<Used> {
    const turbo = turboReport(this.#options.cache, this.#options.runs);
    return {
      report: { turbo },
      message: `${Object.keys(turbo).length} Turbo entries`,
    };
  }
}

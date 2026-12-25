// The cache machinery of every job that runs repository code: Check's own,
// and Test's and Build's, which import it. The volume check runs before
// anything reads the caches; the script then runs with the Turbo cache and,
// for private repositories, the Namespace Nix cache. These jobs hold no
// OIDC token: on main they pack what they built and what they used from each
// cache into one unsigned file and pass its SHA-256 to their Sign job.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { manifestKey } from "@quantile-co/factory-shared/server/artifact/types";
import { writeUnsigned } from "@quantile-co/factory-shared/server/artifact/unsigned";
import { verifyManifest } from "@quantile-co/factory-shared/server/cache/manifest";
import {
  checkNix,
  collectNix,
  nixHook,
} from "@quantile-co/factory-shared/server/cache/nix";
import { turboHook } from "@quantile-co/factory-shared/server/cache/turbo";
import type { Manifest } from "@quantile-co/factory-shared/server/cache/types";
import {
  checkVolume,
  report,
} from "@quantile-co/factory-shared/server/cache/volume";
import type { Hook } from "@quantile-co/factory-shared/server/runner/types";
import type { Context } from "../../types.ts";

/**
 * Main's signed cache manifest, or undefined if there is none or it isn't
 * validly signed. Any other download failure throws, so Sign never drops
 * other workflows' sections because of a network error.
 */
export function downloadManifest(context: Context): Manifest | undefined {
  const { artifacts, runner, caches } = context;
  const work = mkdtempSync(join(runner.work, "manifest-"));
  try {
    const file = join(work, "cache.json");
    if (
      !artifacts.download(
        "signed",
        manifestKey(runner.identity.repository),
        file,
      )
    )
      return undefined;
    return verifyManifest(
      readFileSync(file, "utf8"),
      runner.identity.repository,
      caches.publicKey,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The volume check steps: `nix` checks the volume's /nix, else the other caches. */
export function checkCacheVolume(context: Context, nix: boolean): void {
  const { caches, runner } = context;
  if (nix) {
    console.log(
      checkNix("/", caches.staticNix, caches.trustedKeys, runner.work),
    );
    return;
  }
  let manifest: Manifest | undefined;
  try {
    manifest = downloadManifest(context);
  } catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
  }
  console.log(
    checkVolume(caches.locations, manifest, runner.identity.workspace),
  );
}

/**
 * Run `job` with the workflow caches. On main, pack what it built and used
 * into the unsigned file and pass its SHA-256 to the Sign job.
 */
export async function withCaches<T>(
  context: Context,
  job: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const { caches, runner, signal } = context;
  if (caches.provider === "") return runner.run([], job, signal);
  const unsigned = caches.unsigned;
  // Each job runs on a fresh VM, so collect what was registered since it
  // booted, including the dev shell. Paths on the shared volume were
  // registered by earlier jobs, possibly branch jobs, and are never collected.
  const since = Math.floor(Date.now() / 1000 - uptime());
  const hooks: Hook[] = [
    // Public repositories read Nix from Cachix; private ones also read the
    // Namespace Nix cache, which holds only paths Sign signed.
    ...(caches.provider === "namespace"
      ? [nixHook({ start: caches.startNix, publicKey: caches.publicKey })]
      : []),
    turboHook({
      cache: () => caches.turbo("2h"),
      publicKey: caches.publicKey,
      unsigned: unsigned === "" ? "" : join(unsigned, "turbo"),
      mask: runner.mask,
    }),
    // On main, Turbo records each script's hashes for the report.
    ...(unsigned === ""
      ? []
      : [{ setup: async () => ({ env: { TURBO_RUN_SUMMARY: "true" } }) }]),
  ];
  const result = await runner.run(hooks, job, signal);
  if (unsigned !== "") {
    mkdirSync(unsigned, { recursive: true });
    const count = await collectNix(
      join(unsigned, "nix"),
      since,
      caches.substituters,
      runner.execute,
      signal,
    );
    // What this run used from each cache, for Sign to sign into the manifest.
    writeFileSync(
      join(unsigned, "report.json"),
      JSON.stringify(report(caches.locations)),
    );
    const { repository, run } = runner.identity;
    const sha256 = writeUnsigned(
      context.artifacts,
      repository,
      run,
      unsigned,
      runner.work,
    );
    runner.output("unsigned", sha256);
    console.log(
      `Handed ${count} unsigned Nix paths to the Sign job (sha256 ${sha256}).`,
    );
  }
  return result;
}

/** Check's job: `pnpm run check` with the workflow caches. */
export async function handleCheckJob(context: Context): Promise<void> {
  await withCaches(context, async (env) =>
    context.runner.script("check", env, context.signal),
  );
}

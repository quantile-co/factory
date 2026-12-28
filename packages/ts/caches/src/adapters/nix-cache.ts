// The Nix store of a job: the volume's /nix, checked by nix-store.ts, and
// the Nix binary caches. Jobs that run repository code collect what they
// built for Sign, which pushes it to Cachix or the Namespace Nix cache.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import type { Execute } from "@quantile-co/factory-runner/types/execution.ts";
import type { Hook } from "@quantile-co/factory-runner/types/hook.ts";
import type { Cache, Used } from "../services/cache.ts";
import { checkNix } from "./nix-store.ts";

/**
 * Store path hashes that any of `caches` already serves, so nobody uploads or
 * signs them again.
 */
export async function published(
  hashes: readonly string[],
  caches: readonly string[],
): Promise<Set<string>> {
  const result = new Set<string>();
  let next = 0;
  const worker = async () => {
    while (next < hashes.length) {
      const hash = hashes[next++];
      if (hash === undefined) {
        return;
      }
      for (const cache of caches) {
        const response = await fetch(`${cache}/${hash}.narinfo`, {
          method: "HEAD",
        });
        if (response.ok) {
          result.add(hash);
          break;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  return result;
}

interface RegisteredPath {
  readonly narHash: string;
  readonly narSize: number;
  readonly references: readonly string[];
  readonly signatures?: readonly string[];
  readonly registrationTime?: number;
}

/**
 * Write what this job built for main's Sign job, which signs and pushes it:
 * unsigned NARs and narinfos of the unsigned paths registered since `since`,
 * which include files that evaluation adds to the store. Paths that
 * `substituters` already serve are left out. nix copy
 * to a file cache needs each reference to be there, so stub narinfos stand
 * in for references built elsewhere until the copy finishes.
 */
async function collectNix(
  directory: string,
  since: number,
  substituters: readonly string[],
  execute: Execute,
  signal?: AbortSignal,
): Promise<number> {
  // nix path-info --json-format 2 documents this shape.
  const { info } = JSON.parse(
    await execute(
      "nix",
      ["path-info", "--all", "--json", "--json-format", "2"],
      { signal },
    ),
  ) as { info: Record<string, RegisteredPath | null> };
  const until = Math.floor(Date.now() / 1000);
  const registered = Object.entries(info)
    .filter(([name, path]) => {
      if (path === null || name.endsWith(".drv")) return false;
      const time = path.registrationTime ?? 0;
      return (
        (path.signatures ?? []).length === 0 && time >= since && time <= until
      );
    })
    .map(([name]) => name);
  const served = await published(
    registered.map((name) => name.slice(0, 32)),
    substituters,
  );
  const built = registered.filter((name) => !served.has(name.slice(0, 32)));
  if (built.length === 0) return 0;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "nix-cache-info"), "StoreDir: /nix/store\n");
  const inside = new Set(built);
  const stubs = new Set<string>();
  for (const name of built)
    for (const reference of info[name]?.references ?? [])
      if (!inside.has(reference)) stubs.add(reference);
  const stubFiles = [...stubs].map((name) => {
    const path = info[name];
    if (!path) throw new Error(`Missing path info for ${name}`);
    const file = join(directory, `${name.slice(0, 32)}.narinfo`);
    writeFileSync(
      file,
      `StorePath: /nix/store/${name}\nURL: nar/stub\nCompression: none\nNarHash: ${path.narHash}\nNarSize: ${path.narSize}\nReferences: \n`,
    );
    return file;
  });
  try {
    await execute(
      "nix",
      [
        "copy",
        "--no-recursive",
        "--stdin",
        "--to",
        `file://${directory}?compression=xz`,
      ],
      {
        signal,
        input: `${built.map((name) => `/nix/store/${name}`).join("\n")}\n`,
      },
    );
  } finally {
    for (const file of stubFiles) rmSync(file, { force: true });
  }
  return built.length;
}

/** What the Nix store of a job needs. */
export interface NixCacheOptions {
  /** The root the volume's /nix is under: `/` on a runner. */
  readonly root: string;
  /** The static nix the workflow fetched for the volume check. */
  readonly nix: string;
  /** The keys the volume check trusts, space-separated. */
  readonly trustedKeys: string;
  /** Where the volume check keeps its scratch directory. */
  readonly work: string;
  /**
   * For private repositories: a local substituter for the Namespace Nix
   * cache, and the cache public key its paths must carry.
   */
  readonly substituter?: {
    readonly start: (
      signal?: AbortSignal,
    ) => Promise<{ url: string; stop: () => Promise<void> }>;
    readonly publicKey: string;
  };
  /** On main, the file cache what the job built is copied to for Sign. */
  readonly unsigned: string;
  /** Binary caches that already serve paths, so nobody pushes them again. */
  readonly substituters: readonly string[];
  readonly execute: Execute;
}

/** The Nix store: /nix on the volume, and the binary caches a job reads. */
export class NixCache implements Cache {
  readonly #options: NixCacheOptions;
  // Each job runs on a fresh VM, so it collects what was registered since
  // the VM booted, including the dev shell. Paths on the shared volume were
  // registered by earlier jobs, possibly branch jobs, and are never collected.
  readonly #since = Math.floor(Date.now() / 1000 - uptime());

  constructor(options: NixCacheOptions) {
    this.#options = options;
  }

  verify(): string {
    const { root, nix, trustedKeys, work } = this.#options;
    return checkNix(root, nix, trustedKeys, work);
  }

  // Public repositories read Nix from Cachix; private ones also read the
  // Namespace Nix cache, which holds only paths Sign signed.
  hooks(): readonly Hook[] {
    const { substituter } = this.#options;
    if (substituter === undefined) return [];
    return [
      {
        setup: async (env, signal) => {
          if (!/^[\w.-]+:[A-Za-z0-9+/=]+$/.test(substituter.publicKey))
            throw new Error("Invalid cache public key");
          const cache = await substituter.start(signal);
          return {
            env: {
              NIX_CONFIG: `${env.NIX_CONFIG ?? ""}\nextra-substituters = ${cache.url}\nextra-trusted-public-keys = ${substituter.publicKey}\nrequire-sigs = true`,
            },
            teardown: cache.stop,
          };
        },
      },
    ];
  }

  async report(signal?: AbortSignal): Promise<Used> {
    const { unsigned, substituters, execute } = this.#options;
    const count = await collectNix(
      unsigned,
      this.#since,
      substituters,
      execute,
      signal,
    );
    return { report: {}, message: `${count} unsigned Nix paths` };
  }
}

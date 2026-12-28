// The Nix store on the volume and the Nix binary caches. Any branch can
// write the volume's /nix, including its database and profiles, so the check
// runs only the static nix, configured from here alone. It keeps a path only
// if a trusted key signed it or its content matches its content address,
// deletes every other path with everything that refers to it, and removes
// store entries the database doesn't list, so the installer can't adopt a
// planted copy of itself. Jobs that run repository code collect what they
// built for Sign, which pushes it to Cachix or the Namespace Nix cache.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import type { Execute } from "@quantile-co/factory-runner/types/execution.ts";
import type { Hook } from "@quantile-co/factory-runner/types/hook.ts";
import type { Cache, Used } from "../services/cache.ts";
import { entries, isFile, remove } from "./node-volume.ts";

interface NixPathInfo {
  readonly narHash: string;
  readonly references: readonly string[];
  readonly ca: { readonly method: string; readonly hash: string } | null;
}

/**
 * Check the Nix store under `root` with the static `nix`, keeping only what
 * one of `trustedKeys` signed or what matches its content address. If the
 * store still fails verification, it clears /nix.
 */
export function checkNix(
  root: string,
  nix: string,
  trustedKeys: string,
  parent: string,
): string {
  const top = join(root, "nix");
  const store = join(top, "store");
  const clear = () => {
    for (const name of entries(top)) remove(join(top, name));
  };
  // Profiles and GC roots could point the installer at an old path; the rest
  // is disposable.
  for (const path of [
    "var/nix/profiles",
    "var/nix/gcroots",
    "var/nix/temproots",
    "store/.links",
  ])
    remove(join(top, path));
  if (!isFile(join(top, "var/nix/db/db.sqlite"))) {
    clear();
    return "No Nix database on the volume; cleared /nix.";
  }
  const work = mkdtempSync(join(parent, "quantile-factory-nix-"));
  try {
    const env = {
      HOME: work,
      TMPDIR: work,
      NIX_CONF_DIR: work,
      NIX_USER_CONF_FILES: join(work, "none"),
      XDG_CONFIG_HOME: work,
      XDG_CACHE_HOME: work,
      NIX_CONFIG: [
        "experimental-features = nix-command",
        `trusted-public-keys = ${trustedKeys}`,
        "substituters =",
        "build-users-group =",
        "sandbox = false",
      ].join("\n"),
    };
    const run = (args: readonly string[], input?: string) =>
      spawnSync(nix, ["--store", `local?root=${root}`, ...args], {
        env,
        input,
        encoding: "utf8",
        maxBuffer: 1 << 30,
      });
    const verify = () =>
      run(["store", "verify", "--all", "--sigs-needed", "1"]);
    const failures = (stderr: string) =>
      stderr
        .split("\n")
        .filter((line) => /was modified|is untrusted|^error/.test(line));
    const valid = () => {
      const result = run([
        "path-info",
        "--all",
        "--json",
        "--json-format",
        "2",
      ]);
      if (result.status !== 0) throw new Error(result.stderr);
      // nix path-info --json-format 2 documents this shape.
      const info = (
        JSON.parse(result.stdout) as {
          info: Record<string, NixPathInfo | null>;
        }
      ).info;
      return new Map(
        Object.entries(info).filter(
          (entry): entry is [string, NixPathInfo] => entry[1] !== null,
        ),
      );
    };
    // verify checks contents and signatures, but trusts any path that claims
    // a content address, so check each claim's hash too.
    const bad = new Set(
      [
        ...verify().stderr.matchAll(
          /path '\/nix\/store\/([^']*)' (?:was modified|is untrusted)/g,
        ),
      ].map((match) => match[1] ?? ""),
    );
    const paths = valid();
    for (const [name, info] of paths) {
      if (info.ca === null) continue;
      const { method, hash } = info.ca;
      const path = join(store, name);
      const fileHash = () => {
        const algorithm = hash.slice(0, hash.indexOf("-"));
        try {
          return `${algorithm}-${createHash(algorithm).update(readFileSync(path)).digest("base64")}`;
        } catch {
          return undefined;
        }
      };
      const honest =
        method === "nar"
          ? hash === info.narHash
          : (method === "flat" || method === "text") &&
            isFile(path) &&
            fileHash() === hash;
      if (!honest) bad.add(name);
    }
    const lines: string[] = [];
    if (bad.size > 0) {
      lines.push(
        `Deleting ${bad.size} untrusted paths and every path that refers to them:`,
        ...[...bad].sort().map((name) => `  /nix/store/${name}`),
      );
      const referrers = new Map<string, string[]>();
      for (const [name, info] of paths)
        for (const reference of info.references)
          if (reference !== name)
            referrers.set(reference, [
              ...(referrers.get(reference) ?? []),
              name,
            ]);
      const doomed = new Set(bad);
      for (const name of doomed)
        for (const referrer of referrers.get(name) ?? []) doomed.add(referrer);
      const deleted = run(
        ["store", "delete", "--ignore-liveness", "--stdin"],
        [...doomed].map((name) => `/nix/store/${name}\n`).join(""),
      );
      // verify wouldn't catch a false content address that survived.
      if (deleted.status !== 0) {
        clear();
        return [...lines, "Couldn't delete them; cleared /nix:", deleted.stderr]
          .join("\n")
          .trimEnd();
      }
    }
    // The installer copies a path only if it's missing, so remove every
    // store entry the database doesn't list, and anything else under /nix.
    const kept = valid();
    for (const name of entries(store))
      if (!kept.has(name)) remove(join(store, name));
    for (const name of entries(top))
      if (name !== "store" && name !== "var") remove(join(top, name));
    // Anything still failing means the store can't be trusted at all.
    const final = verify();
    const remaining = failures(final.stderr);
    if (final.status !== 0 || remaining.length > 0) {
      clear();
      return [
        ...lines,
        "The Nix store on the volume still fails verification; cleared /nix:",
        ...remaining,
      ].join("\n");
    }
    lines.push(`Nix store on the volume verified: ${kept.size} paths kept.`);
    return lines.join("\n");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Nix binary caches.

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
  ) as {
    info: Record<
      string,
      {
        narHash: string;
        narSize: number;
        references: string[];
        signatures?: string[];
        registrationTime?: number;
      } | null
    >;
  };
  const until = Math.floor(Date.now() / 1000);
  const registered = Object.entries(info)
    .filter(
      ([name, path]) =>
        path !== null &&
        !name.endsWith(".drv") &&
        (path.signatures ?? []).length === 0 &&
        (path.registrationTime ?? 0) >= since &&
        (path.registrationTime ?? 0) <= until,
    )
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

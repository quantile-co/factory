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
import { join } from "node:path";
import type { Execute, Hook } from "../runner/types.ts";
import { entries, isFile, remove } from "./manifest.ts";
import type { NarInfo } from "./types.ts";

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
export async function collectNix(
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

export function field(info: NarInfo, name: string): string {
  const value = info.fields.get(name);
  if (value === undefined) throw new Error(`${info.file} has no ${name}`);
  return value;
}
export function references(info: NarInfo): string[] {
  return (info.fields.get("References") ?? "").split(" ").filter(Boolean);
}
/** The narinfos in a file cache, references before the paths that need them. */
export function narinfos(directory: string): NarInfo[] {
  const result = entries(directory)
    .filter((name) => name.endsWith(".narinfo"))
    .map((name) => {
      const text = readFileSync(join(directory, name), "utf8");
      const fields = new Map<string, string>();
      for (const line of text.split("\n")) {
        const separator = line.indexOf(": ");
        if (separator > 0)
          fields.set(line.slice(0, separator), line.slice(separator + 2));
      }
      return { file: name, fields, text };
    });
  const byPath = new Map(
    result.map((info) => [info.fields.get("StorePath"), info]),
  );
  const ordered: NarInfo[] = [];
  const seen = new Set<NarInfo>();
  const visit = (info: NarInfo) => {
    if (seen.has(info)) return;
    seen.add(info);
    for (const reference of references(info)) {
      const dependency = byPath.get(`/nix/store/${reference}`);
      if (dependency !== undefined) visit(dependency);
    }
    ordered.push(info);
  };
  for (const info of result) visit(info);
  return ordered;
}
// Nix verifies this fingerprint against the narinfo's signature.
export function fingerprint(info: NarInfo): string {
  return [
    "1",
    field(info, "StorePath"),
    field(info, "NarHash"),
    field(info, "NarSize"),
    references(info)
      .map((reference) => `/nix/store/${reference}`)
      .join(","),
  ].join(";");
}

/**
 * The Namespace Nix cache around a job's script, for private repositories:
 * a local substituter whose paths must carry `publicKey`'s signature.
 */
export function nixHook(options: {
  readonly start: (
    signal?: AbortSignal,
  ) => Promise<{ url: string; stop: () => Promise<void> }>;
  readonly publicKey: string;
}): Hook {
  return {
    setup: async (env, signal) => {
      if (!/^[\w.-]+:[A-Za-z0-9+/=]+$/.test(options.publicKey))
        throw new Error("Invalid cache public key");
      const cache = await options.start(signal);
      return {
        env: {
          NIX_CONFIG: `${env.NIX_CONFIG ?? ""}\nextra-substituters = ${cache.url}\nextra-trusted-public-keys = ${options.publicKey}\nrequire-sigs = true`,
        },
        teardown: cache.stop,
      };
    },
  };
}

// The Nix store on the volume. Any branch can write the volume's /nix,
// including its database and profiles, so the check runs only the static
// nix, configured from here alone. It keeps a path only if a trusted key
// signed it or its content matches its content address, deletes every other
// path with everything that refers to it, and removes store entries the
// database doesn't list, so the installer can't adopt a planted copy of
// itself.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { entries, isFile, remove } from "./node-volume.ts";

interface NixPathInfo {
  readonly narHash: string;
  readonly references: readonly string[];
  readonly ca: { readonly method: string; readonly hash: string } | null;
}

type RunNix = (
  args: readonly string[],
  input?: string,
) => SpawnSyncReturns<string>;

/** The static `nix` on the store under `root`, configured from here alone. */
function staticNix(
  nix: string,
  root: string,
  trustedKeys: string,
  work: string,
): RunNix {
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
  return (args, input) =>
    spawnSync(nix, ["--store", `local?root=${root}`, ...args], {
      env,
      input,
      encoding: "utf8",
      maxBuffer: 1 << 30,
    });
}

function verifyStore(run: RunNix): SpawnSyncReturns<string> {
  return run(["store", "verify", "--all", "--sigs-needed", "1"]);
}

/** Every valid path the database lists, by name. */
function validPaths(run: RunNix): Map<string, NixPathInfo> {
  const result = run(["path-info", "--all", "--json", "--json-format", "2"]);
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
}

/** Whether the content at `path` is what `info`'s content address claims. */
function honest(path: string, info: NixPathInfo): boolean {
  if (info.ca === null) return true;
  const { method, hash } = info.ca;
  if (method === "nar") return hash === info.narHash;
  if ((method !== "flat" && method !== "text") || !isFile(path)) return false;
  const algorithm = hash.slice(0, hash.indexOf("-"));
  try {
    return (
      `${algorithm}-${createHash(algorithm).update(readFileSync(path)).digest("base64")}` ===
      hash
    );
  } catch {
    return false;
  }
}

/** `bad` and every path in `paths` that refers to one of them, however far. */
function withReferrers(
  bad: ReadonlySet<string>,
  paths: ReadonlyMap<string, NixPathInfo>,
): Set<string> {
  const referrers = new Map<string, string[]>();
  for (const [name, info] of paths)
    for (const reference of info.references)
      if (reference !== name)
        referrers.set(reference, [...(referrers.get(reference) ?? []), name]);
  const doomed = new Set(bad);
  for (const name of doomed)
    for (const referrer of referrers.get(name) ?? []) doomed.add(referrer);
  return doomed;
}

// The installer copies a path only if it's missing, so remove every store
// entry the database doesn't list, and anything else under /nix.
function removeUnlisted(top: string, kept: ReadonlyMap<string, unknown>): void {
  const store = join(top, "store");
  for (const name of entries(store))
    if (!kept.has(name)) remove(join(store, name));
  for (const name of entries(top))
    if (name !== "store" && name !== "var") remove(join(top, name));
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
    const run = staticNix(nix, root, trustedKeys, work);
    // verify checks contents and signatures, but trusts any path that claims
    // a content address, so check each claim's hash too.
    const bad = new Set(
      [
        ...verifyStore(run).stderr.matchAll(
          /path '\/nix\/store\/([^']*)' (?:was modified|is untrusted)/g,
        ),
      ].map((match) => match[1] ?? ""),
    );
    const paths = validPaths(run);
    for (const [name, info] of paths)
      if (!honest(join(top, "store", name), info)) bad.add(name);
    const lines: string[] = [];
    if (bad.size > 0) {
      lines.push(
        `Deleting ${bad.size} untrusted paths and every path that refers to them:`,
        ...[...bad].sort().map((name) => `  /nix/store/${name}`),
      );
      const deleted = run(
        ["store", "delete", "--ignore-liveness", "--stdin"],
        [...withReferrers(bad, paths)]
          .map((name) => `/nix/store/${name}\n`)
          .join(""),
      );
      // verify wouldn't catch a false content address that survived.
      if (deleted.status !== 0) {
        clear();
        return [...lines, "Couldn't delete them; cleared /nix:", deleted.stderr]
          .join("\n")
          .trimEnd();
      }
    }
    const kept = validPaths(run);
    removeUnlisted(top, kept);
    // Anything still failing means the store can't be trusted at all.
    const final = verifyStore(run);
    const remaining = final.stderr
      .split("\n")
      .filter((line) => /was modified|is untrusted|^error/.test(line));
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

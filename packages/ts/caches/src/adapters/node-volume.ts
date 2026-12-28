// The runner's cache volume on disk: where each cache lives, and the file
// helpers the caches share. Any branch can write the volume, so nothing here
// follows a symbolic link or trusts a name.
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Volume } from "../services/volume.ts";

export function sha256(data: string | Readonly<Uint8Array>): string {
  return createHash("sha256").update(data).digest("hex");
}

export function fileSha256(path: string): string {
  return sha256(readFileSync(path));
}

/** A directory's entries, sorted; none for a missing directory. */
export function entries(directory: string): string[] {
  try {
    return readdirSync(directory).sort();
  } catch {
    return [];
  }
}

export function isFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

export function isDirectory(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

// Nix leaves directories read-only, so make a path writable first.
export function remove(path: string): void {
  const writable = (target: string, recurse: boolean): void => {
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat?.isDirectory() !== true) return;
    chmodSync(target, stat.mode | 0o700);
    if (recurse)
      for (const name of readdirSync(target))
        writable(join(target, name), true);
  };
  try {
    writable(dirname(path), false);
    writable(path, true);
  } catch {
    /* rmSync reports what still can't be removed. */
  }
  rmSync(path, { recursive: true, force: true });
}

/** The runner's disk, for the services that read it. */
export class NodeVolume implements Volume {
  list(directory: string): string[] {
    return entries(directory);
  }

  read(path: string): string | undefined {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  }
}

/** Where a job keeps each cache. */
export interface Locations {
  /** The pnpm store, if the job's environment names one. */
  readonly pnpmStore?: string;
  readonly lockfile: string;
  readonly turboCache: string;
  readonly turboRuns: string;
}

/** The caches of the checkout at `root`, with the pnpm store the job set. */
export function locations(pnpmStore: string, root: string): Locations {
  return {
    pnpmStore: pnpmStore === "" ? undefined : pnpmStore,
    lockfile: join(root, "pnpm-lock.yaml"),
    turboCache: join(root, ".turbo", "cache"),
    turboRuns: join(root, ".turbo", "runs"),
  };
}

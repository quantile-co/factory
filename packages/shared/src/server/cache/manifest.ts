// The signed cache manifest: the pnpm index rows, Turbo entries, Go build
// actions and uv cache entries main vouches for, one section per workflow.
// Any branch can write the repository's cache volume, so every job that
// mounts it runs the volume check first, which keeps only what the manifest
// names or what matches its own content hash. On main, the job that runs
// repository code reports what it used, and Sign signs that report into the
// manifest. Each cache's report and check live in their own module here;
// this one owns the format and the helpers they share. Its envelope keeps
// the field name `list`, which manifests already signed use.
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { keyVerifier } from "./key.ts";
import type { Entries, Manifest, Report, Section, Signer } from "./types.ts";

interface Envelope {
  readonly repository: string;
  readonly list: string;
  readonly signature: string;
}

export const hex64 = /^[0-9a-f]{64}$/;
export const turboHash = /^[0-9a-f]{16}$|^[0-9a-f]{64}$/;
export const pnpmKey = /^sha\d+-[A-Za-z0-9+/]+=*\t[^\t\n]+$/;
// A relative path without empty, `.` or `..` parts.
export const uvKey = /^(?:(?!\.\.?(?:\/|$))[^/\0\n]+\/)*(?!\.\.?$)[^/\0\n]+$/;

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
// Go and Nix leave directories read-only, so make a path writable first.
export function remove(path: string): void {
  const writable = (target: string, recurse: boolean) => {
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

function manifestMessage(repository: string, list: string): string {
  return `quantile_factory_cache_1;${repository};sha256:${sha256(list)}`;
}
function record(
  value: unknown,
  keys: Readonly<RegExp>,
  values: Readonly<RegExp>,
): Entries {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Expected an object");
  const result: Entries = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!keys.test(key) || typeof entry !== "string" || !values.test(entry))
      throw new Error(`Invalid cache manifest entry ${key}`);
    result[key] = entry;
  }
  return result;
}
function section(value: unknown): Section {
  // Each field is checked by record().
  const { turbo, go, uv } = (value ?? {}) as {
    turbo?: unknown;
    go?: unknown;
    uv?: unknown;
  };
  return {
    turbo: record(turbo ?? {}, turboHash, hex64),
    go: record(go ?? {}, hex64, hex64),
    uv: record(uv ?? {}, uvKey, hex64),
  };
}
export function parseReport(text: string): Report {
  // Each field is checked by record() and section().
  const value = JSON.parse(text) as { pnpm?: unknown };
  return { pnpm: record(value.pnpm ?? {}, pnpmKey, hex64), ...section(value) };
}
function parseManifest(text: string): Manifest {
  // Each field is checked below.
  const value = JSON.parse(text) as { pnpm?: unknown; sections?: unknown };
  if (typeof value.sections !== "object" || value.sections === null)
    throw new Error("Expected sections");
  const sections: Record<string, Section> = {};
  for (const [name, entry] of Object.entries(value.sections))
    sections[name] = section(entry);
  return { pnpm: record(value.pnpm ?? {}, pnpmKey, hex64), sections };
}

/** The manifest if this repository's main signed it with `publicKey`. */
export function verifyManifest(
  text: string,
  repository: string,
  publicKey: string,
): Manifest | undefined {
  const check = keyVerifier(publicKey);
  try {
    // Each field is checked before use.
    const envelope = JSON.parse(text) as Partial<Envelope>;
    if (
      envelope.repository !== repository ||
      typeof envelope.list !== "string" ||
      typeof envelope.signature !== "string" ||
      !check(manifestMessage(repository, envelope.list), envelope.signature)
    )
      return undefined;
    return parseManifest(envelope.list);
  } catch {
    return undefined;
  }
}
/**
 * Sign's new manifest: main's latest report replaces the pnpm rows, which every
 * workflow installs from the same lockfile, and this workflow's section.
 * Other workflows' sections stay as their own Sign jobs left them.
 */
export function updateManifest(
  previous: Manifest | undefined,
  repository: string,
  workflow: string,
  report: Report,
  signer: Signer,
): string {
  const manifest: Manifest = {
    pnpm: report.pnpm,
    sections: {
      ...previous?.sections,
      [workflow]: { turbo: report.turbo, go: report.go, uv: report.uv },
    },
  };
  const text = JSON.stringify(manifest);
  const envelope: Envelope = {
    repository,
    list: text,
    signature: signer(manifestMessage(repository, text)),
  };
  return `${JSON.stringify(envelope)}\n`;
}

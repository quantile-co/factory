// The signed cache list: the pnpm index rows, Turbo entries, Go build
// actions and uv cache entries main vouches for, one section per workflow.
// Any branch can write the repository's cache volume, so every job that
// mounts it runs the volume check first, which keeps only what the list
// names or what matches its own content hash. On main, the code job reports
// what it used, and Sign signs that report into the list. Each cache's
// report and check live in their own module here; this one owns the format
// and the helpers they share. It imports only Node built-ins, so jobs run it
// with a pinned Node.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type Entries = Record<string, string>;
/** What one workflow's code job used on main. */
export interface Section {
  /** Turbo task hash → SHA-256 of its `.tar.zst`. */
  readonly turbo: Readonly<Entries>;
  /** Go build action ID → output ID. */
  readonly go: Readonly<Entries>;
  /** Path in uv's cache → SHA-256 of a file, link or unpacked wheel. */
  readonly uv: Readonly<Entries>;
}
/** What main's code job reports to its Sign job. */
export interface Report extends Section {
  /** pnpm index row key → SHA-256 of the row's canonical form. */
  readonly pnpm: Readonly<Entries>;
}
export interface CacheList {
  readonly pnpm: Readonly<Entries>;
  /** One section per workflow, by name; each Sign replaces only its own. */
  readonly sections: Readonly<Record<string, Section>>;
}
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

// Keys are Nix keys: name:base64(64-byte Ed25519 secret) and
// name:base64(32-byte public key). Signatures are name:base64(signature).
export function keySigner(
  secret: string,
  publicKey: string,
): (message: string) => string {
  const separator = secret.indexOf(":");
  const name = secret.slice(0, separator);
  const raw = Buffer.from(secret.slice(separator + 1), "base64");
  if (separator < 1 || raw.length !== 64)
    throw new Error("Invalid cache signing key");
  const key = createPrivateKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      d: raw.subarray(0, 32).toString("base64url"),
      x: raw.subarray(32).toString("base64url"),
    },
    format: "jwk",
  });
  // createPublicKey exports the key the seed derives, not the stored half.
  const derived = createPublicKey(key).export({ format: "jwk" }).x ?? "";
  if (
    `${name}:${Buffer.from(derived, "base64url").toString("base64")}` !==
    publicKey.trim()
  )
    throw new Error(
      "The cache signing key does not match QUANTILE_FACTORY_PUBLIC_KEY",
    );
  return (message) =>
    `${name}:${sign(null, Buffer.from(message), key).toString("base64")}`;
}
export function keyVerifier(
  publicKey: string,
): (message: string, signature: string) => boolean {
  const trimmed = publicKey.trim();
  const separator = trimmed.indexOf(":");
  const name = trimmed.slice(0, separator);
  const raw = Buffer.from(trimmed.slice(separator + 1), "base64");
  if (separator < 1 || raw.length !== 32)
    throw new Error("Invalid cache public key");
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
    format: "jwk",
  });
  return (message, signature) => {
    const [tagName, value, extra] = signature.split(":");
    return (
      tagName === name &&
      value !== undefined &&
      extra === undefined &&
      verify(null, Buffer.from(message), key, Buffer.from(value, "base64"))
    );
  };
}

function listMessage(repository: string, list: string): string {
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
      throw new Error(`Invalid cache list entry ${key}`);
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
function parseList(text: string): CacheList {
  // Each field is checked below.
  const value = JSON.parse(text) as { pnpm?: unknown; sections?: unknown };
  if (typeof value.sections !== "object" || value.sections === null)
    throw new Error("Expected sections");
  const sections: Record<string, Section> = {};
  for (const [name, entry] of Object.entries(value.sections))
    sections[name] = section(entry);
  return { pnpm: record(value.pnpm ?? {}, pnpmKey, hex64), sections };
}

/** The list if this repository's main signed it with `publicKey`. */
export function verifyList(
  text: string,
  repository: string,
  publicKey: string,
): CacheList | undefined {
  const check = keyVerifier(publicKey);
  try {
    // Each field is checked before use.
    const envelope = JSON.parse(text) as Partial<Envelope>;
    if (
      envelope.repository !== repository ||
      typeof envelope.list !== "string" ||
      typeof envelope.signature !== "string" ||
      !check(listMessage(repository, envelope.list), envelope.signature)
    )
      return undefined;
    return parseList(envelope.list);
  } catch {
    return undefined;
  }
}
/**
 * Sign's new list: main's latest report replaces the pnpm rows, which every
 * workflow installs from the same lockfile, and this workflow's section.
 * Other workflows' sections stay as their own Sign jobs left them.
 */
export function updateList(
  previous: CacheList | undefined,
  repository: string,
  workflow: string,
  report: Report,
  signer: (message: string) => string,
): string {
  const list: CacheList = {
    pnpm: report.pnpm,
    sections: {
      ...previous?.sections,
      [workflow]: { turbo: report.turbo, go: report.go, uv: report.uv },
    },
  };
  const text = JSON.stringify(list);
  const envelope: Envelope = {
    repository,
    list: text,
    signature: signer(listMessage(repository, text)),
  };
  return `${JSON.stringify(envelope)}\n`;
}

// Language and build tool caches: the Turbo proxy that accepts only
// artifacts main's Sign job signed, the Nix paths a code job built, and the
// signed cache list of the pnpm index rows, Turbo entries, Go build actions
// and uv cache entries main vouches for. Any branch can write the
// repository's cache volume, so every job that mounts it runs `check` first,
// which keeps only what the list names or what matches its own content hash,
// and Go modules that match go.sum. On main, the code job reports what it
// used, and Sign signs that report into the list. It imports only Node
// built-ins, so jobs run it with a pinned Node.
import { execFileSync, spawnSync } from "node:child_process";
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
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Execute, Runner } from "#index.ts";
import { namespace } from "#namespace.ts";

type Entries = Record<string, string>;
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

const hex64 = /^[0-9a-f]{64}$/;
const turboHash = /^[0-9a-f]{16}$|^[0-9a-f]{64}$/;
const pnpmKey = /^sha\d+-[A-Za-z0-9+/]+=*\t[^\t\n]+$/;
// A relative path without empty, `.` or `..` parts.
const uvKey = /^(?:(?!\.\.?(?:\/|$))[^/\0\n]+\/)*(?!\.\.?$)[^/\0\n]+$/;

function sha256(data: string | Readonly<Uint8Array>): string {
  return createHash("sha256").update(data).digest("hex");
}
function fileSha256(path: string): string {
  return sha256(readFileSync(path));
}
function entries(directory: string): string[] {
  try {
    return readdirSync(directory).sort();
  } catch {
    return [];
  }
}
function isFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}
function isDirectory(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}
// Go and Nix leave directories read-only, so make a path writable first.
function remove(path: string): void {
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
function keyVerifier(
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

// pnpm's index rows are msgpackr records. Decode one into plain values.
function decodeRow(data: Readonly<Uint8Array>): unknown {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const records = new Map<number, readonly string[]>();
  let at = 0;
  const take = (length: number): Uint8Array => {
    if (at + length > data.length) throw new Error("Truncated pnpm row");
    const value = data.subarray(at, at + length);
    at += length;
    return value;
  };
  const number = (length: number, get: (offset: number) => number) => {
    take(length);
    return get(at - length);
  };
  const text = (length: number) => Buffer.from(take(length)).toString("utf8");
  const items = (count: number) => Array.from({ length: count }, () => read());
  const map = (count: number) => {
    const result: Record<string, unknown> = {};
    for (let i = 0; i < count; i++) {
      const key = read();
      if (typeof key !== "string") throw new Error("Non-string map key");
      result[key] = read();
    }
    return result;
  };
  const instance = (id: number) => {
    const keys = records.get(id);
    if (keys === undefined) throw new Error(`Undefined record ${id}`);
    return Object.fromEntries(keys.map((key) => [key, read()]));
  };
  const big = (value: bigint) =>
    value >= BigInt(Number.MIN_SAFE_INTEGER) &&
    value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : `${value}n`;
  function read(): unknown {
    const byte = take(1)[0] ?? 0;
    if (byte < 0x40) return byte;
    // msgpackr uses 0x40 to 0x7f for record references.
    if (byte < 0x80) return instance(byte);
    if (byte < 0x90) return map(byte & 0x0f);
    if (byte < 0xa0) return items(byte & 0x0f);
    if (byte < 0xc0) return text(byte & 0x1f);
    if (byte >= 0xe0) return byte - 0x100;
    switch (byte) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
        return { bin: Buffer.from(take(number(1, (o) => view.getUint8(o)))) };
      case 0xc5:
        return { bin: Buffer.from(take(number(2, (o) => view.getUint16(o)))) };
      case 0xc6:
        return { bin: Buffer.from(take(number(4, (o) => view.getUint32(o)))) };
      case 0xca:
        return number(4, (o) => view.getFloat32(o));
      case 0xcb:
        return number(8, (o) => view.getFloat64(o));
      case 0xcc:
        return number(1, (o) => view.getUint8(o));
      case 0xcd:
        return number(2, (o) => view.getUint16(o));
      case 0xce:
        return number(4, (o) => view.getUint32(o));
      case 0xcf:
        take(8);
        return big(view.getBigUint64(at - 8));
      case 0xd0:
        return number(1, (o) => view.getInt8(o));
      case 0xd1:
        return number(2, (o) => view.getInt16(o));
      case 0xd2:
        return number(4, (o) => view.getInt32(o));
      case 0xd3:
        take(8);
        return big(view.getBigInt64(at - 8));
      case 0xd9:
        return text(number(1, (o) => view.getUint8(o)));
      case 0xda:
        return text(number(2, (o) => view.getUint16(o)));
      case 0xdb:
        return text(number(4, (o) => view.getUint32(o)));
      case 0xdc:
        return items(number(2, (o) => view.getUint16(o)));
      case 0xdd:
        return items(number(4, (o) => view.getUint32(o)));
      case 0xde:
        return map(number(2, (o) => view.getUint16(o)));
      case 0xdf:
        return map(number(4, (o) => view.getUint32(o)));
      case 0xd4: {
        // A record definition: its ID, its keys, then its first instance.
        const [type, id] = take(2);
        if (type !== 0x72 || id === undefined || id < 0x40 || id >= 0x80)
          throw new Error("Unsupported msgpack extension");
        const keys = read();
        if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string"))
          throw new Error("Invalid record definition");
        // The check above found only strings.
        records.set(id, keys as string[]);
        return instance(id);
      }
      default:
        throw new Error(`Unsupported msgpack byte ${byte}`);
    }
  }
  const value = read();
  if (at !== data.length) throw new Error("Trailing bytes in pnpm row");
  return value;
}
// pnpm rewrites checkedAt when it rechecks a package, and msgpackr's record
// layout depends on write order, so the list hashes neither.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array)
    return { bin: Buffer.from(value).toString("base64") };
  // Decoded maps and records are plain objects; arrays and bytes are handled above.
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .filter((key) => key !== "checkedAt")
      .sort()
      .map((key) => [key, canonical(object[key])]),
  );
}
/** SHA-256 of an index row's canonical form, or undefined if it won't decode. */
export function rowHash(data: Readonly<Uint8Array>): string | undefined {
  try {
    return sha256(JSON.stringify(canonical(decodeRow(data))));
  } catch {
    return undefined;
  }
}
// pnpm keeps one index database per store layout version, such as v11.
function pnpmIndexes(store: string): string[] {
  return entries(store)
    .filter((name) => /^v\d+$/.test(name))
    .map((name) => join(store, name));
}
interface Row {
  readonly key: string;
  readonly data: Uint8Array;
}
// A branch may have written the database, so check each column's type.
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Node owns DatabaseSync, a mutable handle.
function rows(db: DatabaseSync): Row[] {
  return db
    .prepare("select key, data from package_index")
    .all()
    .flatMap(({ key, data }) =>
      typeof key === "string" && data instanceof Uint8Array
        ? [{ key, data }]
        : [],
    );
}
/** Index rows for the lockfile's packages, by canonical hash. */
export function pnpmReport(store: string, lockfile: string): Entries {
  const integrities = new Set(
    [...lockfile.matchAll(/integrity: (sha\d+-[A-Za-z0-9+/]+=*)/g)].map(
      (match) => match[1],
    ),
  );
  const report: Entries = {};
  for (const directory of pnpmIndexes(store)) {
    if (!isFile(join(directory, "index.db"))) continue;
    const db = new DatabaseSync(join(directory, "index.db"), {
      readOnly: true,
    });
    try {
      for (const row of rows(db)) {
        const hash = rowHash(row.data);
        if (
          hash !== undefined &&
          pnpmKey.test(row.key) &&
          integrities.has(row.key.split("\t")[0])
        )
          report[row.key] = hash;
      }
    } finally {
      db.close();
    }
  }
  return report;
}
// pnpm 12's schema. The check rebuilds the database from the rows it keeps,
// so nothing a branch added to the file, such as a trigger, survives.
const pnpmSchema = `
  PRAGMA journal_mode=WAL;
  CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID;
  CREATE TABLE package_index_alias (key TEXT PRIMARY KEY, target TEXT NOT NULL) WITHOUT ROWID;
`;
function keptRows(database: string, listed: Readonly<Entries>): Row[] {
  try {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      // A branch wrote this file, so its schema runs no functions.
      db.exec("PRAGMA trusted_schema=OFF");
      return rows(db).filter(
        (row) =>
          listed[row.key] !== undefined &&
          listed[row.key] === rowHash(row.data),
      );
    } finally {
      db.close();
    }
  } catch {
    // Not a database pnpm could have written.
    return [];
  }
}
/**
 * Keep only listed index rows, and store files whose contents match their
 * names. pnpm trusts a row for which files a package has, and names each
 * store file by the SHA-512 of its contents. Aliases only speed up lookups,
 * and pnpm adds back what it needs.
 */
export function checkPnpm(
  store: string,
  listed: Readonly<Entries>,
): { rows: number; deletedFiles: number } {
  let kept = 0;
  let deletedFiles = 0;
  for (const name of entries(store))
    if (!/^v\d+$/.test(name) || !isDirectory(join(store, name)))
      remove(join(store, name));
  for (const directory of pnpmIndexes(store)) {
    const database = join(directory, "index.db");
    const verified = isFile(database) ? keptRows(database, listed) : [];
    for (const name of entries(directory))
      if (name !== "files") remove(join(directory, name));
    const db = new DatabaseSync(database);
    try {
      db.exec(pnpmSchema);
      const insert = db.prepare(
        "INSERT INTO package_index (key, data) VALUES (?, ?)",
      );
      for (const row of verified) insert.run(row.key, row.data);
    } finally {
      db.close();
    }
    kept += verified.length;
    const root = join(directory, "files");
    for (const prefix of entries(root)) {
      const folder = join(root, prefix);
      if (!/^[0-9a-f]{2}$/.test(prefix) || !isDirectory(folder)) {
        remove(folder);
        deletedFiles++;
        continue;
      }
      for (const name of entries(folder)) {
        const path = join(folder, name);
        const digest = /^([0-9a-f]{126})(?:-exec)?$/.exec(name)?.[1];
        if (
          digest === undefined ||
          !isFile(path) ||
          createHash("sha512").update(readFileSync(path)).digest("hex") !==
            prefix + digest
        ) {
          remove(path);
          deletedFiles++;
        }
      }
    }
  }
  return { rows: kept, deletedFiles };
}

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

/** Every build action in Go's build cache, with its output ID. */
export function goReport(gocache: string): Entries {
  const report: Entries = {};
  for (const prefix of entries(gocache))
    for (const name of entries(join(gocache, prefix))) {
      const id = /^([0-9a-f]{64})-a$/.exec(name)?.[1];
      const path = join(gocache, prefix, name);
      if (id === undefined || !isFile(path)) continue;
      const entry = /^v1 ([0-9a-f]{64}) ([0-9a-f]{64}) /.exec(
        readFileSync(path, "utf8"),
      );
      if (entry?.[1] === id && entry[2] !== undefined) report[id] = entry[2];
    }
  return report;
}
// Go escapes capitals in module cache paths as `!` and the lower-case letter.
function escapeModule(path: string): string {
  return path.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}
/** go.sum hashes by escaped `<module>@<version>` and `…/go.mod`. */
export function goSums(texts: readonly string[]): Entries {
  const sums: Entries = {};
  for (const text of texts)
    for (const line of text.split("\n")) {
      const [module, version, hash] = line.trim().split(/\s+/);
      if (module === undefined || version === undefined || hash === undefined)
        continue;
      sums[`${escapeModule(module)}@${escapeModule(version)}`] = hash;
    }
  return sums;
}
// Go's h1 hash: SHA-256 over "<SHA-256 of file>  <name>\n" for each file,
// sorted by name.
function h1(
  files: readonly { readonly name: string; readonly path: string }[],
): string {
  const summary = [...files]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((file) => `${fileSha256(file.path)}  ${file.name}\n`)
    .join("");
  return `h1:${createHash("sha256").update(summary).digest("base64")}`;
}
// Every regular file under `directory`, or undefined if it holds anything
// else, such as a symlink.
function moduleFiles(
  directory: string,
  prefix: string,
): { name: string; path: string }[] | undefined {
  const result: { name: string; path: string }[] = [];
  for (const name of entries(directory)) {
    const path = join(directory, name);
    if (isDirectory(path)) {
      const nested = moduleFiles(path, `${prefix}/${name}`);
      if (nested === undefined) return undefined;
      result.push(...nested);
    } else if (isFile(path)) result.push({ name: `${prefix}/${name}`, path });
    else return undefined;
  }
  return result;
}
function unescapeModule(path: string): string {
  return path.replace(/!([a-z])/g, (_, letter: string) => letter.toUpperCase());
}
/**
 * Keep build outputs whose contents match their names, actions main listed,
 * and module files and directories whose hashes go.sum records; delete the
 * rest, including downloaded zips, which Go trusts by their .ziphash.
 */
export function checkGo(
  gocache: string,
  modcache: string,
  listed: Readonly<Entries>,
  sums: Readonly<Entries>,
): { deleted: number } {
  let deleted = 0;
  const drop = (path: string) => {
    remove(path);
    deleted++;
  };
  for (const name of entries(gocache)) {
    const folder = join(gocache, name);
    if (!/^[0-9a-f]{2}$/.test(name) || !isDirectory(folder)) {
      // README and trim.txt carry no build output.
      if (!["README", "trim.txt"].includes(name) || !isFile(folder))
        drop(folder);
      continue;
    }
    for (const entry of entries(folder)) {
      const path = join(folder, entry);
      const output = /^([0-9a-f]{64})-d$/.exec(entry)?.[1];
      const action = /^([0-9a-f]{64})-a$/.exec(entry)?.[1];
      const ok =
        isFile(path) &&
        (output !== undefined
          ? fileSha256(path) === output
          : action !== undefined &&
            listed[action] !== undefined &&
            readFileSync(path, "utf8").startsWith(
              `v1 ${action} ${listed[action]} `,
            ));
      if (!ok) drop(path);
    }
  }
  const download = join(modcache, "cache", "download");
  for (const name of entries(join(modcache, "cache")))
    if (name !== "download") drop(join(modcache, "cache", name));
  const walkDownload = (directory: string, module: string) => {
    for (const name of entries(directory)) {
      const path = join(directory, name);
      if (name === "@v" && isDirectory(path)) {
        for (const file of entries(path)) {
          const match = /^(.+)\.(mod|ziphash)$/.exec(file);
          const key = `${module}@${match?.[1]}`;
          const target = join(path, file);
          const ok =
            match !== null &&
            isFile(target) &&
            (match[2] === "mod"
              ? sums[`${key}/go.mod`] !== undefined &&
                h1([{ name: "go.mod", path: target }]) === sums[`${key}/go.mod`]
              : sums[key] !== undefined &&
                readFileSync(target, "utf8") === sums[key]);
          if (!ok) drop(target);
        }
      } else if (isDirectory(path))
        walkDownload(path, module === "" ? name : `${module}/${name}`);
      else drop(path);
    }
  };
  walkDownload(download, "");
  const walkModules = (directory: string, module: string) => {
    for (const name of entries(directory)) {
      const path = join(directory, name);
      const key = module === "" ? name : `${module}/${name}`;
      if (module === "" && name === "cache") continue;
      if (!isDirectory(path)) drop(path);
      else if (!name.includes("@")) walkModules(path, key);
      else {
        const files = moduleFiles(path, unescapeModule(key));
        if (
          files === undefined ||
          sums[key] === undefined ||
          h1(files) !== sums[key]
        )
          drop(path);
      }
    }
  };
  walkModules(modcache, "");
  return { deleted };
}

// uv rebuilds these on demand, and a planted index page or interpreter
// record could change what it resolves, so the check always deletes them,
// with each source build's unpacked tree.
const uvVolatile = /^(?:simple|interpreter|builds)-v\d+$/;
// What an entry holds: a file's mode and contents, a link's target, or a
// directory's entries in order.
function uvHash(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink() === true)
    return sha256(`link\0${readlinkSync(path)}`);
  if (stat?.isFile() === true)
    return sha256(
      `file\0${(stat.mode & 0o111) === 0 ? "-" : "x"}\0${fileSha256(path)}`,
    );
  if (stat?.isDirectory() !== true) return undefined;
  const parts: string[] = [];
  for (const name of entries(path)) {
    const hash = uvHash(join(path, name));
    if (hash === undefined) return undefined;
    parts.push(`${name}\0${hash}\n`);
  }
  return sha256(`directory\0${parts.join("")}`);
}
// Each file and link by its path, except that an unpacked wheel in
// archive-v*, which the venv copies whole, is one entry.
function uvEntries(
  cache: string,
  visit: (key: string, path: string) => void,
  drop: (path: string) => void,
): void {
  const walk = (directory: string, key: string) => {
    for (const name of entries(directory)) {
      const path = join(directory, name);
      const child = key === "" ? name : `${key}/${name}`;
      if (key === "" && uvVolatile.test(name)) drop(path);
      else if (/^sdists-v\d+\/.+\/src$/.test(child) && isDirectory(path))
        drop(path);
      else if (/^archive-v\d+$/.test(key) || !isDirectory(path))
        visit(child, path);
      else walk(path, child);
    }
  };
  walk(cache, "");
}
/** Every entry in uv's cache, for main's report. */
export function uvReport(cache: string): Entries {
  const report: Entries = {};
  uvEntries(
    cache,
    (key, path) => {
      const hash = uvHash(path);
      if (hash !== undefined && uvKey.test(key)) report[key] = hash;
    },
    () => undefined,
  );
  return report;
}
/**
 * Keep only entries main listed with the same hash. uv checks a wheel's hash
 * against uv.lock only when it downloads it, and links the venv from the
 * unpacked copy, so an unlisted entry could put any code in the venv.
 */
export function checkUv(
  cache: string,
  listed: Readonly<Entries>,
): { kept: number; deleted: number } {
  let kept = 0;
  let deleted = 0;
  const drop = (path: string) => {
    remove(path);
    deleted++;
  };
  uvEntries(
    cache,
    (key, path) => {
      if (listed[key] !== undefined && listed[key] === uvHash(path)) kept++;
      else drop(path);
    },
    drop,
  );
  return { kept, deleted };
}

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

// The Turbo cache. Any branch can write the remote cache, so readers go
// through a local proxy that accepts only artifacts main's Sign job signed:
// the signature covers the team, the artifact's hash and the SHA-256 of its
// body, so an altered artifact or one replayed under another hash is a miss.
// Nothing written through the proxy reaches the cache. On main, it keeps
// Turbo's uploads in a directory that the Sign job signs and pushes.

export interface TurboProxy {
  readonly url: string;
  readonly close: () => Promise<void>;
}
/** Where a remote Turbo cache is and a token for it. */
export interface TurboCache {
  readonly api: string;
  readonly team: string;
  readonly token: string;
}

// The Sign job signs exactly this text.
export function turboMessage(team: string, hash: string, body: Buffer): string {
  return `quantile_factory_turbo_1;${team};${hash};sha256:${sha256(body)}`;
}

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Node owns IncomingMessage, a mutable stream.
async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  // Node streams HTTP request bodies as Buffers unless an encoding is set.
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
function readOwn(directory: string, hash: string): Buffer | undefined {
  try {
    return readFileSync(join(directory, hash));
  } catch {
    return undefined;
  }
}

export async function startTurboProxy(
  cache: TurboCache,
  publicKey: string,
  // Set only on main: keep uploads here for the Sign job.
  unsignedDir = "",
): Promise<TurboProxy> {
  const check = keyVerifier(publicKey);
  const trusted = (hash: string, body: Buffer, tag: string) =>
    check(turboMessage(cache.team, hash, body), tag);
  const upstream = cache.api.replace(/\/+$/, "");
  if (unsignedDir !== "") mkdirSync(unsignedDir, { recursive: true });
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const method = request.method ?? "GET";
        const match = /^\/v8\/artifacts\/([0-9A-Za-z_-]+)$/.exec(url.pathname);
        const hash =
          match?.[1] === undefined || ["status", "events"].includes(match[1])
            ? undefined
            : match[1];
        if (hash !== undefined && method === "PUT" && unsignedDir !== "") {
          const body = await readBody(request);
          writeFileSync(join(unsignedDir, hash), body);
          const duration = request.headers["x-artifact-duration"];
          if (typeof duration === "string" && /^[0-9]+$/.test(duration))
            writeFileSync(join(unsignedDir, `${hash}.duration`), duration);
          response.statusCode = 202;
          response.end();
          return;
        }
        if (hash !== undefined && method !== "GET" && method !== "HEAD") {
          response.statusCode = 403;
          response.end();
          return;
        }
        if (hash !== undefined && unsignedDir !== "") {
          // This job's own uploads; Sign hasn't pushed them yet.
          const own = readOwn(unsignedDir, hash);
          if (own !== undefined) {
            response.statusCode = 200;
            response.setHeader("content-type", "application/octet-stream");
            response.end(method === "HEAD" ? undefined : own);
            return;
          }
        }
        if (method !== "GET" && method !== "HEAD") {
          // Usage events and anything else that writes stay local.
          await readBody(request);
          response.statusCode = 200;
          response.end();
          return;
        }
        const upstreamResponse = await fetch(
          `${upstream}${url.pathname}${url.search}`,
          { method, headers: { authorization: `Bearer ${cache.token}` } },
        );
        if (hash === undefined) {
          // The status check and other reads pass through unchanged.
          response.statusCode = upstreamResponse.status;
          const responseType = upstreamResponse.headers.get("content-type");
          if (responseType !== null)
            response.setHeader("content-type", responseType);
          response.end(Buffer.from(await upstreamResponse.arrayBuffer()));
          return;
        }
        const tag = upstreamResponse.headers.get("x-artifact-tag");
        if (!upstreamResponse.ok || tag === null) {
          await upstreamResponse.body?.cancel();
          response.statusCode = 404;
          response.end();
          return;
        }
        if (method === "HEAD") {
          // A HEAD has no body to check; the GET that follows checks it.
          response.statusCode = 200;
          response.end();
          return;
        }
        const artifact = Buffer.from(await upstreamResponse.arrayBuffer());
        if (!trusted(hash, artifact, tag)) {
          console.error(
            `Turbo cache: rejected unsigned or altered artifact ${hash}`,
          );
          response.statusCode = 404;
          response.end();
          return;
        }
        response.statusCode = 200;
        response.setHeader("content-type", "application/octet-stream");
        const duration = upstreamResponse.headers.get("x-artifact-duration");
        if (duration !== null)
          response.setHeader("x-artifact-duration", duration);
        response.end(artifact);
      } catch {
        if (!response.headersSent) response.statusCode = 502;
        response.end();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Turbo cache proxy has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Sign and upload each Turbo artifact in `directory`; returns the count. */
export async function pushTurbo(
  directory: string,
  cache: TurboCache,
  signer: (message: string) => string,
): Promise<number> {
  const hashes = entries(directory).filter((name) =>
    /^[0-9A-Za-z_-]+$/.test(name),
  );
  for (const hash of hashes) {
    const body = readFileSync(join(directory, hash));
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cache.token}`,
      "Content-Type": "application/octet-stream",
      "x-artifact-tag": signer(turboMessage(cache.team, hash, body)),
    };
    const duration = join(directory, `${hash}.duration`);
    if (isFile(duration))
      headers["x-artifact-duration"] = readFileSync(duration, "utf8").trim();
    const url = new URL(
      `${cache.api.replace(/\/+$/, "")}/v8/artifacts/${hash}`,
    );
    url.searchParams.set("slug", cache.team);
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: new Uint8Array(body),
    });
    if (!response.ok)
      throw new Error(`Turbo upload of ${hash} failed (${response.status})`);
  }
  return hashes.length;
}

// The Nix store on the volume. Any branch can write it, including its
// database and profiles, so the check runs only the static nix, configured
// from here alone. It keeps a path only if a trusted key signed it or its
// content matches its content address, deletes every other path with
// everything that refers to it, and removes store entries the database
// doesn't list, so the installer can't adopt a planted copy of itself.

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
  const work = mkdtempSync(join(tmpdir(), "quantile-factory-nix-"));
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
 * cache.nixos.org or the owner's Cachix already serve are left out. nix copy
 * to a file cache needs each reference to be there, so stub narinfos stand
 * in for references built elsewhere until the copy finishes.
 */
export async function collectNix(
  directory: string,
  since: number,
  owner: string,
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
  if (!/^[\w-]+$/.test(owner))
    throw new Error("Invalid GITHUB_REPOSITORY_OWNER");
  const served = await published(
    registered.map((name) => name.slice(0, 32)),
    ["https://cache.nixos.org", `https://${owner}.cachix.org`],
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

export interface NarInfo {
  readonly file: string;
  readonly fields: ReadonlyMap<string, string>;
  readonly text: string;
}
export function field(info: NarInfo, name: string): string {
  const value = info.fields.get(name);
  if (value === undefined) throw new Error(`${info.file} has no ${name}`);
  return value;
}
function references(info: NarInfo): string[] {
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

// Cachix signs uploads with its own key, so the narinfo carries no signature.
// This follows the multipart upload that `cachix push` uses.
export async function pushCachix(
  directory: string,
  infos: readonly NarInfo[],
  cache: string,
  token: string,
): Promise<void> {
  const api = `https://app.cachix.org/api/v1/cache/${cache}`;
  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${api}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        `Cachix ${path.split("?")[0]} failed (${response.status})`,
      );
    const text = await response.text();
    return text === "" ? undefined : JSON.parse(text);
  };
  const chunk = 32 * 1024 * 1024;
  for (const info of infos) {
    const nar = field(info, "URL");
    const compression = field(info, "Compression");
    if (compression !== "xz") throw new Error(`${nar} is not xz`);
    const body = readFileSync(join(directory, nar));
    // Cachix's multipart API documents these response fields.
    const { narId, uploadId } = (await call(
      "multipart-nar?compression=xz",
    )) as { narId: string; uploadId: string };
    const query = `uploadId=${encodeURIComponent(uploadId)}`;
    const parts: { partNumber: number; eTag: string }[] = [];
    for (let offset = 0, partNumber = 1; offset < body.length; partNumber++) {
      const part = body.subarray(offset, offset + chunk);
      offset += part.length;
      const contentMD5 = createHash("md5").update(part).digest("base64");
      // Cachix's multipart API documents this response field.
      const { uploadUrl } = (await call(
        `multipart-nar/${narId}?${query}&partNumber=${partNumber}`,
        { contentMD5 },
      )) as { uploadUrl: string };
      const response = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-MD5": contentMD5,
        },
        body: new Uint8Array(part),
      });
      const eTag = response.headers.get("etag");
      if (!response.ok || eTag === null)
        throw new Error(`Cachix part upload failed (${response.status})`);
      parts.push({ partNumber, eTag });
    }
    const storePath = field(info, "StorePath").slice("/nix/store/".length);
    const deriver = info.fields.get("Deriver");
    await call(`multipart-nar/${narId}/complete?${query}`, {
      parts,
      narInfoCreate: {
        cStoreHash: storePath.slice(0, 32),
        cStoreSuffix: storePath.slice(33),
        cNarHash: field(info, "NarHash"),
        cNarSize: Number(field(info, "NarSize")),
        cFileHash: sha256(body),
        cFileSize: statSync(join(directory, nar)).size,
        cReferences: references(info),
        cDeriver: deriver ?? "unknown-deriver",
        cSig: null,
        cCa: info.fields.get("CA") ?? null,
      },
    });
  }
}

// `cache.ts nix` checks the volume's /nix with the static nix the step
// fetched; `cache.ts` then checks the other caches.
if (import.meta.main) {
  if (process.argv[2] === "nix")
    console.log(
      checkNix(
        "/",
        join(process.env.RUNNER_TEMP ?? "", "nix-static"),
        process.env.QUANTILE_FACTORY_TRUSTED_KEYS ?? "",
      ),
    );
  else {
    const work = mkdtempSync(join(tmpdir(), "quantile-factory-check-"));
    try {
      checkVolume(namespace(process.env, work), process.env);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

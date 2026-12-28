// pnpm's content-addressable store: the index rows main listed, and the
// store files they name, are the only ones a job keeps.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Cache, Used } from "../services/cache.ts";
import { type Entries, type Manifest, pnpmKey } from "../types/manifest.ts";
import { entries, isDirectory, isFile, remove, sha256 } from "./node-volume.ts";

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

/** The pnpm store at `store`, which installs the packages `lockfile` lists. */
export class PnpmCache implements Cache {
  readonly #store: string;
  readonly #lockfile: string;

  constructor(store: string, lockfile: string) {
    this.#store = store;
    this.#lockfile = lockfile;
  }

  verify(manifest: Manifest | undefined): string {
    const result = checkPnpm(this.#store, manifest?.pnpm ?? {});
    return `pnpm: kept ${result.rows} listed index rows; deleted ${result.deletedFiles} store files.`;
  }

  hooks(): readonly [] {
    return [];
  }

  async report(): Promise<Used> {
    let lockfile = "";
    try {
      lockfile = readFileSync(this.#lockfile, "utf8");
    } catch {
      /* No lockfile, so no pnpm rows. */
    }
    const pnpm = pnpmReport(this.#store, lockfile);
    return {
      report: { pnpm },
      message: `${Object.keys(pnpm).length} pnpm index rows`,
    };
  }
}

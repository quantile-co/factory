// pnpm's content-addressable store: the index rows main listed, and the
// store files they name, are the only ones a job keeps.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Cache, Used } from "../services/cache.ts";
import { type Entries, type Manifest, pnpmKey } from "../types/manifest.ts";
import { entries, isDirectory, isFile, remove } from "./node-volume.ts";
import { rowHash } from "./pnpm-row.ts";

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
// pnpm names each store file by the SHA-512 of its contents. Removes what
// doesn't match its name under `root`; returns how many it removed.
function removeMismatched(root: string): number {
  let removed = 0;
  for (const prefix of entries(root)) {
    const folder = join(root, prefix);
    if (!/^[0-9a-f]{2}$/.test(prefix) || !isDirectory(folder)) {
      remove(folder);
      removed++;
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
        removed++;
      }
    }
  }
  return removed;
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
    deletedFiles += removeMismatched(join(directory, "files"));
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

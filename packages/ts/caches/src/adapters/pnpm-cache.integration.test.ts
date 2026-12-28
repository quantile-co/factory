import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { checkPnpm, PnpmCache, pnpmReport } from "./pnpm-cache.ts";
import { rowHash } from "./pnpm-row.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    execFileSync("chmod", ["-R", "u+w", root]);
    rmSync(root, { recursive: true });
  }
});
function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), "factory-caches-"));
  roots.push(root);
  return root;
}
function sha(algorithm: string, data: string | Buffer): string {
  return createHash(algorithm).update(data).digest("hex");
}

// pnpm 12's index: msgpackr records, keyed by integrity and package.
const row = (checkedAt: number) =>
  Buffer.from([
    // Record 0x40 with keys checkedAt and name.
    0xd4,
    0x72,
    0x40,
    0x92,
    0xa9,
    ...Buffer.from("checkedAt"),
    0xa4,
    ...Buffer.from("name"),
    // checkedAt as a uint32, then name "a".
    0xce,
    0,
    0,
    0,
    checkedAt,
    0xa1,
    0x61,
  ]);
function store(root: string, rows: Record<string, Buffer>) {
  const directory = join(root, "store", "v11");
  mkdirSync(join(directory, "files"), { recursive: true });
  const db = new DatabaseSync(join(directory, "index.db"));
  db.exec(
    "CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID; CREATE TABLE package_index_alias (key TEXT PRIMARY KEY, target TEXT NOT NULL) WITHOUT ROWID",
  );
  for (const [key, data] of Object.entries(rows))
    db.prepare("INSERT INTO package_index VALUES (?, ?)").run(key, data);
  return { store: join(root, "store"), db };
}
function storeFile(storeDir: string, content: string, suffix = ""): string {
  const digest = sha("sha512", content);
  const folder = join(storeDir, "v11", "files", digest.slice(0, 2));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${digest.slice(2)}${suffix}`);
  writeFileSync(path, content);
  return path;
}

it("hashes pnpm rows without checkedAt and keeps only listed rows and honest files", () => {
  expect(rowHash(row(1))).toBe(rowHash(row(2)));
  expect(rowHash(Buffer.from([0xc1]))).toBe(undefined);
  const root = temporary();
  const listedKey = "sha512-AA==\ta@1.0.0";
  const { store: dir, db } = store(root, {
    [listedKey]: row(1),
    "sha512-BB==\tb@1.0.0": row(1),
    "sha512-CC==\tc@1.0.0": row(1),
  });
  // A trigger a branch planted to re-add what the check deletes.
  db.exec(
    "CREATE TRIGGER planted AFTER DELETE ON package_index BEGIN INSERT INTO package_index_alias VALUES (old.key, 'x'); END",
  );
  db.close();
  const listed = pnpmReport(
    dir,
    `packages:\n  a@1.0.0:\n    resolution: {integrity: sha512-AA==}\n`,
  );
  expect(Object.keys(listed)).toEqual([listedKey]);
  const honest = storeFile(dir, "honest", "-exec");
  const forged = storeFile(dir, "forged");
  writeFileSync(forged, "changed");
  writeFileSync(join(dir, "v11", "files", "zz"), "planted");
  // Main later saw row b with a different body, so the volume's b is stale.
  const result = checkPnpm(dir, {
    ...listed,
    "sha512-BB==\tb@1.0.0": "9".repeat(64),
  });
  expect(result).toEqual({ rows: 1, deletedFiles: 2 });
  expect(existsSync(honest)).toBe(true);
  expect(existsSync(forged)).toBe(false);
  const after = new DatabaseSync(join(dir, "v11", "index.db"), {
    readOnly: true,
  });
  expect(after.prepare("select key from package_index").all()).toEqual([
    { key: listedKey },
  ]);
  expect(
    after
      .prepare("select name from sqlite_master where type = 'trigger'")
      .all(),
  ).toEqual([]);
  after.close();
});

it("checks the store against the manifest's pnpm rows and reports the lockfile's rows", async () => {
  const root = temporary();
  const listedKey = "sha512-AA==\ta@1.0.0";
  const { store: dir, db } = store(root, {
    [listedKey]: row(1),
    "sha512-BB==\tb@1.0.0": row(1),
  });
  db.close();
  const lockfile = join(root, "pnpm-lock.yaml");
  writeFileSync(
    lockfile,
    "packages:\n  a@1.0.0:\n    resolution: {integrity: sha512-AA==}\n",
  );
  const cache = new PnpmCache(dir, lockfile);
  const used = await cache.report();
  expect(used).toEqual({
    report: { pnpm: { [listedKey]: rowHash(row(1)) } },
    message: "1 pnpm index rows",
  });
  expect(cache.hooks()).toEqual([]);
  expect(cache.verify({ pnpm: used.report.pnpm ?? {}, sections: {} })).toBe(
    "pnpm: kept 1 listed index rows; deleted 0 store files.",
  );
  // Without a manifest main signed, no row is trusted.
  expect(cache.verify(undefined)).toBe(
    "pnpm: kept 0 listed index rows; deleted 0 store files.",
  );
  // A job with no lockfile reports no rows.
  expect(
    (await new PnpmCache(dir, join(root, "missing.yaml")).report()).report,
  ).toEqual({ pnpm: {} });
});

// uv's package cache: the volume check keeps the entries main listed, with
// the same contents.
import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import {
  entries,
  fileSha256,
  isDirectory,
  remove,
  sha256,
  uvKey,
} from "./manifest.ts";
import type { Entries } from "./types.ts";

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

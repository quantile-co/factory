// Go's build and module caches: the volume check keeps the build actions
// main listed and the modules that match go.sum.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  entries,
  fileSha256,
  isDirectory,
  isFile,
  remove,
} from "./manifest.ts";
import type { Entries } from "./types.ts";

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

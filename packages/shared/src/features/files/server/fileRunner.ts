// Write or check a repository's managed files. Write copies each copy entry
// whose working-tree file differs and each seed entry that is missing. Check
// fails when an entry is not checked in, or a copy differs from its source in
// the working tree or the index, bytes and executable bits alike.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { FileEntry, Manifest } from "../types.ts";

/** The manifest Nix wrote at path, validated entry by entry. */
export function readManifest(path: string): Manifest {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read the managed-file manifest ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(manifest))
    throw new Error(`${path} is not a list of managed files`);
  return manifest.map((entry: unknown): FileEntry => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("name" in entry) ||
      !("mode" in entry) ||
      !("source" in entry) ||
      typeof entry.name !== "string" ||
      typeof entry.source !== "string" ||
      (entry.mode !== "copy" && entry.mode !== "seed")
    )
      throw new Error(
        `Invalid file entry in ${path}: ${JSON.stringify(entry)}`,
      );
    return { name: entry.name, mode: entry.mode, source: entry.source };
  });
}

// A managed path is relative and normalized: no empty, . or .. parts.
function validName(name: string): boolean {
  return (
    name !== "" &&
    !name.startsWith("/") &&
    !name.includes("\n") &&
    name
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * The paths under root, relative to it, with whether each is a directory or
 * an executable file. Sources follow symlinks, as the store's may link.
 */
function tree(
  root: string,
  follow: boolean,
): Map<string, "directory" | "file" | "executable" | "symlink"> {
  const kinds = new Map<
    string,
    "directory" | "file" | "executable" | "symlink"
  >();
  const visit = (relative: string) => {
    const path = relative === "" ? root : join(root, relative);
    const stats = follow ? statSync(path) : lstatSync(path);
    if (stats.isSymbolicLink()) kinds.set(relative, "symlink");
    else if (stats.isDirectory()) {
      kinds.set(relative, "directory");
      for (const name of readdirSync(path).sort())
        visit(relative === "" ? name : `${relative}/${name}`);
    } else kinds.set(relative, stats.mode & 0o100 ? "executable" : "file");
  };
  visit("");
  return kinds;
}

// Whether target holds exactly source's files, bytes and executable bits,
// with no symlinks.
function matches(source: string, target: string): boolean {
  if (!existsSync(target)) return false;
  const expected = tree(source, true);
  const actual = tree(target, false);
  if (expected.size !== actual.size) return false;
  for (const [path, kind] of expected) {
    if (actual.get(path) !== kind) return false;
    if (
      kind !== "directory" &&
      !readFileSync(join(source, path)).equals(readFileSync(join(target, path)))
    )
      return false;
  }
  return true;
}

/** The index's entries for name: "MODE OBJECT STAGE\tPATH", in Git's order. */
function indexEntries(root: string, name: string): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-s", "-z", "--", `:(literal)${name}`],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    },
  )
    .split("\0")
    .filter((entry) => entry !== "");
}

// Whether the index differs from source: other files, bytes or modes.
function indexedDrift(
  root: string,
  { name, source }: FileEntry,
  index: readonly string[],
): boolean {
  const files = [...tree(source, true)]
    .filter(([, kind]) => kind !== "directory")
    .map(([path, kind]) => ({
      path: path === "" ? name : `${name}/${path}`,
      source: path === "" ? source : join(source, path),
      mode: kind === "executable" ? "100755" : "100644",
    }))
    // Git orders the index by bytes.
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  if (files.length !== index.length) return true;
  const objects = execFileSync(
    "git",
    ["hash-object", "--no-filters", "--", ...files.map((file) => file.source)],
    { cwd: root, encoding: "utf8" },
  )
    .trim()
    .split("\n");
  return files.some((file, position) => {
    const [fields, path] = index[position].split("\t");
    const [mode, object] = fields.split(" ");
    return (
      path !== file.path || mode !== file.mode || object !== objects[position]
    );
  });
}

// Create each missing parent directory, refusing any parent that is not one.
function ensureParents(root: string, name: string): void {
  let directory = root;
  for (const part of name.split("/").slice(0, -1)) {
    directory = join(directory, part);
    if (existsSync(directory) || isLink(directory)) {
      const stats = lstatSync(directory);
      if (!stats.isDirectory())
        throw new Error(`Refusing non-directory parent: ${directory}`);
    } else mkdirSync(directory);
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function makeWritable(path: string): void {
  const stats = lstatSync(path);
  chmodSync(path, stats.mode | 0o200);
  if (stats.isDirectory())
    for (const name of readdirSync(path)) makeWritable(join(path, name));
}

// Replace target with a writable copy of source, staged beside it.
function copy(root: string, { name, source }: FileEntry): void {
  ensureParents(root, name);
  const target = join(root, name);
  if (
    existsSync(target) &&
    statSync(source).isDirectory() !== lstatSync(target).isDirectory()
  )
    throw new Error(`Refusing to change file type: ${target}`);
  const staging = mkdtempSync(join(dirname(target), `.${basename(target)}.`));
  try {
    const staged = join(staging, "copy");
    cpSync(source, staged, { recursive: true, dereference: true });
    makeWritable(staged);
    if (existsSync(target) && lstatSync(target).isDirectory())
      rmSync(target, { recursive: true, force: true });
    renameSync(staged, target);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function validate(root: string, entry: FileEntry): string {
  if (!validName(entry.name))
    throw new Error(`Invalid managed path: ${entry.name}`);
  if (!entry.source.startsWith("/"))
    throw new Error(`Invalid file entry: ${entry.name}`);
  if (!existsSync(entry.source))
    throw new Error(`Missing source for ${entry.name}: ${entry.source}`);
  const target = join(root, entry.name);
  if (isLink(target)) throw new Error(`Refusing symlink: ${target}`);
  return target;
}

/** Copy each changed copy and each missing seed into the repository at root. */
export function writeFiles(root: string, manifest: Manifest): void {
  for (const entry of manifest) {
    const target = validate(root, entry);
    if (
      entry.mode === "copy"
        ? !matches(entry.source, target)
        : !existsSync(target)
    )
      copy(root, entry);
  }
}

/**
 * Fail unless every entry is checked in and every copy matches its source
 * in both the working tree and the index.
 */
export function checkFiles(root: string, manifest: Manifest): void {
  execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    stdio: "ignore",
  });
  const untracked: string[] = [];
  const drift: string[] = [];
  for (const entry of manifest) {
    const target = validate(root, entry);
    const index = indexEntries(root, entry.name);
    if (index.length === 0) untracked.push(entry.name);
    if (
      entry.mode === "copy" &&
      (!matches(entry.source, target) || indexedDrift(root, entry, index))
    )
      drift.push(entry.name);
  }
  if (untracked.length > 0)
    throw new Error(
      `Managed files are not checked in: ${untracked.join(", ")}`,
    );
  if (drift.length > 0)
    throw new Error(
      `Copied files differ from fresh copies: ${drift.join(", ")}`,
    );
}

// A Workspace on disk: node:fs for the files, the git command for the index.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type {
  FileKind,
  IndexEntry,
  Tree,
  TreeFile,
  Workspace,
} from "../services/workspace.ts";
import type { FileEntry } from "../types/manifest.ts";

const maxBuffer = 256 * 1024 * 1024;

// What is at `path`, which exists; a source follows symlinks.
function kindOf(path: string, follow: boolean): FileKind {
  const stats = follow ? statSync(path) : lstatSync(path);
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isDirectory()) return "directory";
  return stats.mode & 0o100 ? "executable" : "file";
}

// Everything at and under `root`, which exists.
function tree(root: string, follow: boolean): Tree {
  const files = new Map<string, TreeFile>();
  const visit = (relative: string): void => {
    const path = relative === "" ? root : join(root, relative);
    const kind = kindOf(path, follow);
    if (kind === "symlink") files.set(relative, { kind });
    else if (kind === "directory") {
      files.set(relative, { kind });
      for (const name of readdirSync(path).sort())
        visit(relative === "" ? name : `${relative}/${name}`);
    } else
      files.set(relative, {
        kind,
        digest: createHash("sha256").update(readFileSync(path)).digest("hex"),
      });
  };
  visit("");
  return files;
}

function makeWritable(path: string): void {
  const stats = lstatSync(path);
  chmodSync(path, stats.mode | 0o200);
  if (stats.isDirectory())
    for (const name of readdirSync(path)) makeWritable(join(path, name));
}

export class NodeWorkspace implements Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  isRepository(): boolean {
    const { status } = spawnSync(
      "git",
      ["rev-parse", "--is-inside-work-tree"],
      { cwd: this.root, stdio: "ignore" },
    );
    return status === 0;
  }

  hasSource(source: string): boolean {
    return existsSync(source);
  }

  source(source: string): Tree {
    return tree(source, true);
  }

  kind(name: string): FileKind | undefined {
    try {
      return kindOf(join(this.root, name), false);
    } catch {
      // Nothing is there, or a parent is not a directory.
      return undefined;
    }
  }

  target(name: string): Tree {
    return tree(join(this.root, name), false);
  }

  indexed(name: string): IndexEntry[] {
    return execFileSync(
      "git",
      ["ls-files", "-s", "-z", "--", `:(literal)${name}`],
      { cwd: this.root, encoding: "utf8", maxBuffer },
    )
      .split("\0")
      .filter((entry) => entry !== "")
      .map((entry) => {
        // "MODE OBJECT STAGE\tPATH"
        const tab = entry.indexOf("\t");
        const [mode = "", object = ""] = entry.slice(0, tab).split(" ");
        return { path: entry.slice(tab + 1), mode, object };
      });
  }

  objects(sources: readonly string[]): string[] {
    if (sources.length === 0) return [];
    return execFileSync(
      "git",
      ["hash-object", "--no-filters", "--", ...sources],
      { cwd: this.root, encoding: "utf8", maxBuffer },
    )
      .trim()
      .split("\n");
  }

  // The copy is staged beside the target and renamed over it, so a reader
  // never sees half a file.
  copy({ name, source }: FileEntry): void {
    const target = join(this.root, name);
    mkdirSync(dirname(target), { recursive: true });
    const staging = mkdtempSync(join(dirname(target), `.${basename(target)}.`));
    try {
      const staged = join(staging, "copy");
      cpSync(source, staged, { recursive: true, dereference: true });
      makeWritable(staged);
      if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory() === true)
        rmSync(target, { recursive: true, force: true });
      renameSync(staged, target);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
}

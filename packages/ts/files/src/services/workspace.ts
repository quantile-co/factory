// The directory managed files are written into, its Git index, and the
// sources they are copied from. Nothing here follows a symbolic link in the
// workspace; a source follows them, as the Nix store's may link.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { type FileEntry, validName } from "../types/manifest.ts";

export type FileKind = "directory" | "file" | "executable" | "symlink";

export interface TreeFile {
  readonly kind: FileKind;
  /** A fingerprint of a file's bytes; a directory or symlink has none. */
  readonly digest?: string;
}

/**
 * Everything at and under one path, by its path below it; the path itself
 * is "".
 */
export type Tree = ReadonlyMap<string, TreeFile>;

/** One entry of the Git index. */
export interface IndexEntry {
  /** The path from the workspace's root. */
  readonly path: string;
  /** Git's file mode, such as 100644. */
  readonly mode: string;
  /** The ID of the Git object that holds the file's bytes. */
  readonly object: string;
}

export interface Workspace {
  /** The directory managed paths start from. */
  readonly root: string;
  /** Whether the root is inside a Git work tree. */
  readonly isRepository: () => boolean;
  readonly hasSource: (source: string) => boolean;
  /** What a source holds, following symlinks. */
  readonly source: (source: string) => Tree;
  /** What is at a path from the root; undefined when nothing is. */
  readonly kind: (name: string) => FileKind | undefined;
  /** What a path from the root holds. */
  readonly target: (name: string) => Tree;
  /** The index's entries at and under a path from the root, every stage. */
  readonly indexed: (name: string) => IndexEntry[];
  /** The ID of the Git object each source file would be stored as. */
  readonly objects: (sources: readonly string[]) => string[];
  /**
   * Replace the entry's path with a writable copy of its source, creating
   * missing parent directories.
   */
  readonly copy: (entry: FileEntry) => void;
}

/** Whether two trees hold the same files: paths, bytes and executable bits. */
export function sameTree(expected: Tree, actual: Tree): boolean {
  if (expected.size !== actual.size) return false;
  for (const [path, file] of expected) {
    const other = actual.get(path);
    if (other?.kind !== file.kind || other.digest !== file.digest) return false;
  }
  return true;
}

/**
 * Refuse an entry Factory must not write or compare: a path that leaves the
 * workspace, a source that is missing, or a symlink where the file goes.
 * Returns what is at the entry's path now.
 */
export function validate(
  workspace: Workspace,
  entry: FileEntry,
): FileKind | undefined {
  if (!validName(entry.name))
    throw new AppError("invalid", `Invalid managed path: ${entry.name}`);
  if (!entry.source.startsWith("/"))
    throw new AppError("invalid", `Invalid file entry: ${entry.name}`);
  if (!workspace.hasSource(entry.source))
    throw new AppError(
      "failed",
      `Missing source for ${entry.name}: ${entry.source}`,
    );
  const kind = workspace.kind(entry.name);
  if (kind === "symlink")
    throw new AppError(
      "failed",
      `Refusing symlink: ${workspace.root}/${entry.name}`,
    );
  return kind;
}

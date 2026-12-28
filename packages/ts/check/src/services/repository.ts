// The checked-out repository a check runs in: what Git tracks, what the next
// push would send, and the files themselves.

export interface Repository {
  /** The repository's root directory. */
  readonly root: string;
  /**
   * The regular files `pathspecs` select, never symlinks or deleted paths;
   * `untracked` adds files Git does not track and does not ignore.
   */
  readonly files: (
    pathspecs: readonly string[],
    untracked: boolean,
  ) => string[];
  /** Every tracked path, including symlinks. */
  readonly tracked: () => string[];
  /** Tracked paths whose mode is executable. */
  readonly executables: () => string[];
  /** Which of `files` Git LFS stores outside the repository. */
  readonly lfs: (files: readonly string[]) => ReadonlySet<string>;
  /** Whether `path` names a tracked file or a directory of tracked files. */
  readonly isTracked: (path: string) => boolean;
  /** The messages of the commits on HEAD that no remote has yet. */
  readonly unpushed: () => string[];
  /** Whether the checkout lacks part of its history. */
  readonly shallow: () => boolean;
  /** Whether the path, from the root, exists; a broken symlink does not. */
  readonly exists: (path: string) => boolean;
  /** Whether the path is a symlink whose target is missing. */
  readonly isBrokenSymlink: (path: string) => boolean;
  /** A file's size in bytes. */
  readonly size: (path: string) => number;
  /** A file's text, by its path from the root; undefined without the file. */
  readonly read: (path: string) => string | undefined;
  /** The first `length` bytes of a file, one character per byte. */
  readonly head: (path: string, length: number) => string;
}

/** Whether a file is text: no NUL byte near its start, as Git decides it. */
export function isText(repository: Repository, path: string): boolean {
  return !repository.head(path, 8000).includes("\0");
}

/**
 * A tool's config flag and file, or nothing when the repository has none, so
 * the tool runs on its own defaults. Absolute for tools that run elsewhere.
 */
export function configFlag(
  repository: Repository,
  flag: string,
  file: string,
  absolute = false,
): string[] {
  if (!repository.exists(file)) return [];
  return [flag, absolute ? `${repository.root}/${file}` : file];
}

const shebang = /^#!.*[/\s](?:bash|sh|dash|ksh)(?:\s|$)/u;

/** Shell source; direnv's .envrc is not a script ShellCheck can follow. */
export function shellFiles(
  repository: Repository,
  pathspecs: readonly string[],
): string[] {
  return repository.files(pathspecs, true).filter((file) => {
    if (file === ".envrc") return false;
    if (file.endsWith(".sh") || file.endsWith(".bash")) return true;
    return shebang.test(repository.head(file, 512).split("\n")[0] ?? "");
  });
}

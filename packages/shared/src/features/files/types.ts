// Managed files: the files Factory's Nix module copies or seeds into a
// repository, listed in a manifest Nix writes to the store.

/**
 * One managed path. A copy must match its source in the working tree and the
 * index; a seed is written once and then belongs to the repository.
 */
export interface FileEntry {
  /** Relative, normalized path in the repository. */
  readonly name: string;
  readonly mode: "copy" | "seed";
  /** Absolute path of the file or directory to copy, usually in the Nix store. */
  readonly source: string;
}

/** The manifest Nix writes: every managed path, by name. */
export type Manifest = readonly FileEntry[];

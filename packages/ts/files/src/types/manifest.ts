// Managed files: the files Factory's Nix module copies or seeds into a
// repository, listed in a manifest Nix writes to the store.
import { AppError } from "@quantile-co/factory-utils/errors.ts";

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

function isFileEntry(entry: unknown): entry is FileEntry {
  if (typeof entry !== "object" || entry === null) return false;
  if (!("name" in entry) || !("mode" in entry) || !("source" in entry))
    return false;
  return (
    typeof entry.name === "string" &&
    typeof entry.source === "string" &&
    (entry.mode === "copy" || entry.mode === "seed")
  );
}

/** The manifest Nix wrote at `path`, from its text, validated entry by entry. */
export function parseManifest(text: string, path: string): Manifest {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new AppError(
      "invalid",
      `Cannot read the managed-file manifest ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!Array.isArray(manifest))
    throw new AppError("invalid", `${path} is not a list of managed files`);
  return manifest.map((entry: unknown): FileEntry => {
    if (!isFileEntry(entry))
      throw new AppError(
        "invalid",
        `Invalid file entry in ${path}: ${JSON.stringify(entry)}`,
      );
    return { name: entry.name, mode: entry.mode, source: entry.source };
  });
}

/** Whether a managed path is relative and normalized: no empty, . or .. parts. */
export function validName(name: string): boolean {
  return (
    name !== "" &&
    !name.startsWith("/") &&
    !name.includes("\n") &&
    name
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

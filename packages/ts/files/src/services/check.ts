// `factory files check`: fail unless every entry is checked in and every
// copy matches its source in both the working tree and the index, bytes and
// executable bits alike.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { FileEntry, Manifest } from "../types/manifest.ts";
import {
  type IndexEntry,
  sameTree,
  type Tree,
  validate,
  type Workspace,
} from "./workspace.ts";

// Whether the index differs from the source: other files, bytes or modes.
function indexedDrift(
  workspace: Workspace,
  entry: FileEntry,
  source: Tree,
  index: readonly IndexEntry[],
): boolean {
  const files = [...source]
    .filter(([, file]) => file.kind !== "directory")
    .map(([path, file]) => ({
      path: path === "" ? entry.name : `${entry.name}/${path}`,
      source: path === "" ? entry.source : `${entry.source}/${path}`,
      mode: file.kind === "executable" ? "100755" : "100644",
    }));
  // An unmerged path has an entry per stage, so the counts differ.
  if (files.length !== index.length) return true;
  const objects = workspace.objects(files.map((file) => file.source));
  const indexed = new Map(index.map((item) => [item.path, item]));
  return files.some((file, position) => {
    const item = indexed.get(file.path);
    return item?.mode !== file.mode || item.object !== objects[position];
  });
}

export function check(workspace: Workspace, manifest: Manifest): void {
  if (!workspace.isRepository())
    throw new AppError("failed", `${workspace.root} is not in a Git work tree`);
  const untracked: string[] = [];
  const drift: string[] = [];
  for (const entry of manifest) {
    const kind = validate(workspace, entry);
    const index = workspace.indexed(entry.name);
    if (index.length === 0) untracked.push(entry.name);
    if (entry.mode !== "copy") continue;
    const source = workspace.source(entry.source);
    if (
      kind === undefined ||
      !sameTree(source, workspace.target(entry.name)) ||
      indexedDrift(workspace, entry, source, index)
    )
      drift.push(entry.name);
  }
  if (untracked.length > 0)
    throw new AppError(
      "failed",
      `Managed files are not checked in: ${untracked.join(", ")}`,
    );
  if (drift.length > 0)
    throw new AppError(
      "failed",
      `Copied files differ from fresh copies: ${drift.join(", ")}`,
    );
}

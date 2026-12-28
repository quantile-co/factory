// `factory files write`: copy each copy entry whose files differ from its
// source, and each seed entry that is missing. A seed that exists belongs to
// the repository and is left alone.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { Manifest } from "../types/manifest.ts";
import { sameTree, validate, type Workspace } from "./workspace.ts";

// A managed file is never written through a parent that is not a directory.
function refuseParents(workspace: Workspace, name: string): void {
  const parts = name.split("/").slice(0, -1);
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const parent = parts.slice(0, depth).join("/");
    const kind = workspace.kind(parent);
    if (kind !== undefined && kind !== "directory")
      throw new AppError(
        "failed",
        `Refusing non-directory parent: ${workspace.root}/${parent}`,
      );
  }
}

export function write(workspace: Workspace, manifest: Manifest): void {
  for (const entry of manifest) {
    const kind = validate(workspace, entry);
    if (entry.mode === "seed") {
      if (kind !== undefined) continue;
      refuseParents(workspace, entry.name);
    } else {
      const source = workspace.source(entry.source);
      if (kind !== undefined && sameTree(source, workspace.target(entry.name)))
        continue;
      refuseParents(workspace, entry.name);
      if (
        kind !== undefined &&
        (source.get("")?.kind === "directory") !== (kind === "directory")
      )
        throw new AppError(
          "failed",
          `Refusing to change file type: ${workspace.root}/${entry.name}`,
        );
    }
    workspace.copy(entry);
  }
}

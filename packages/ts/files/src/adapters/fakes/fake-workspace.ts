// A Workspace for tests: sources, working-tree files and the index, all in
// memory. A source's path is absolute; a working-tree path starts at the
// root. A directory exists where a file lies under it.
import type {
  FileKind,
  IndexEntry,
  Tree,
  TreeFile,
  Workspace,
} from "../../services/workspace.ts";
import type { FileEntry } from "../../types/manifest.ts";

export interface FakeFile {
  readonly kind: Exclude<FileKind, "directory">;
  /** A file's text, or a symlink's target. */
  readonly text: string;
}

/** A regular file with this text. */
export function file(text: string): FakeFile {
  return { kind: "file", text };
}

/** An executable file with this text. */
export function executable(text: string): FakeFile {
  return { kind: "executable", text };
}

/** A symlink to this path. */
export function symlink(target: string): FakeFile {
  return { kind: "symlink", text: target };
}

function object(text: string): string {
  return `object of ${text}`;
}

export class FakeWorkspace implements Workspace {
  readonly root = "/workspace";
  /** Whether the root is in a Git work tree. */
  repository = true;
  /** Every source and working-tree file, by path. */
  readonly files = new Map<string, FakeFile>();
  /** The Git index. */
  index: IndexEntry[] = [];
  /** The name of each entry `copy` wrote, in order. */
  readonly copied: string[] = [];

  /** Put files at paths: sources by absolute path, the rest in the tree. */
  put(files: Readonly<Record<string, FakeFile>>): this {
    for (const [path, entry] of Object.entries(files))
      this.files.set(path, entry);
    return this;
  }

  /** The text of a file, or undefined without one. */
  text(path: string): string | undefined {
    return this.files.get(path)?.text;
  }

  /** Stage what the working tree holds at and under `name`, as `git add`. */
  add(name: string): this {
    this.index = [
      ...this.index.filter(
        ({ path }) => path !== name && !path.startsWith(`${name}/`),
      ),
      ...[...this.#tree(name)]
        .filter(([, entry]) => entry.kind !== "directory")
        .map(([path, entry]) => ({
          path: path === "" ? name : `${name}/${path}`,
          mode: entry.kind === "executable" ? "100755" : "100644",
          object: entry.digest ?? "",
        })),
    ];
    return this;
  }

  isRepository(): boolean {
    return this.repository;
  }

  hasSource(source: string): boolean {
    return this.#kind(source) !== undefined;
  }

  source(source: string): Tree {
    return this.#tree(source);
  }

  kind(name: string): FileKind | undefined {
    return this.#kind(name);
  }

  target(name: string): Tree {
    return this.#tree(name);
  }

  indexed(name: string): IndexEntry[] {
    return this.index.filter(
      ({ path }) => path === name || path.startsWith(`${name}/`),
    );
  }

  objects(sources: readonly string[]): string[] {
    return sources.map((source) => object(this.files.get(source)?.text ?? ""));
  }

  copy({ name, source }: FileEntry): void {
    this.copied.push(name);
    const copies = [...this.#under(source)].map(
      ([path, entry]) =>
        [`${name}${path.slice(source.length)}`, entry] as const,
    );
    for (const [path] of this.#under(name)) this.files.delete(path);
    for (const [path, entry] of copies) this.files.set(path, entry);
  }

  // The files at `path` and under it, by full path.
  #under(path: string): [string, FakeFile][] {
    return [...this.files].filter(
      ([name]) => name === path || name.startsWith(`${path}/`),
    );
  }

  #kind(path: string): FileKind | undefined {
    const exact = this.files.get(path);
    if (exact !== undefined) return exact.kind;
    return this.#under(path).length > 0 ? "directory" : undefined;
  }

  #tree(path: string): Tree {
    const tree = new Map<string, TreeFile>();
    for (const [name, entry] of this.#under(path)) {
      const relative = name === path ? "" : name.slice(path.length + 1);
      const parts = relative.split("/");
      // Each directory between the path and the file.
      for (let depth = 0; relative !== "" && depth < parts.length; depth += 1)
        tree.set(parts.slice(0, depth).join("/"), { kind: "directory" });
      tree.set(
        relative,
        entry.kind === "symlink"
          ? { kind: "symlink" }
          : { kind: entry.kind, digest: object(entry.text) },
      );
    }
    return tree;
  }
}

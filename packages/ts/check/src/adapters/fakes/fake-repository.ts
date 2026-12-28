// A Repository for tests: files by path, in memory. Pathspecs select
// nothing here; `files` returns every file, which is enough for a check's
// own logic.
import type { Repository } from "../../services/repository.ts";

export interface FakeRepositoryOptions {
  readonly files?: Readonly<Record<string, string>>;
  readonly executables?: readonly string[];
  readonly lfs?: readonly string[];
  readonly brokenSymlinks?: readonly string[];
  /** The messages of the commits no remote has yet. */
  readonly unpushed?: readonly string[];
  readonly shallow?: boolean;
}

export class FakeRepository implements Repository {
  readonly root = "/repository";
  /** Each pathspec list `files` was called with, in order. */
  readonly selected: (readonly string[])[] = [];
  readonly #options: FakeRepositoryOptions;

  constructor(options: FakeRepositoryOptions = {}) {
    this.#options = options;
  }

  files(pathspecs: readonly string[]): string[] {
    this.selected.push(pathspecs);
    return this.tracked();
  }

  tracked(): string[] {
    return Object.keys(this.#options.files ?? {});
  }

  executables(): string[] {
    return [...(this.#options.executables ?? [])];
  }

  lfs(files: readonly string[]): ReadonlySet<string> {
    return new Set(
      files.filter((file) => this.#options.lfs?.includes(file) ?? false),
    );
  }

  isTracked(path: string): boolean {
    return this.tracked().some(
      (file) => file === path || file.startsWith(`${path}/`),
    );
  }

  unpushed(): string[] {
    return [...(this.#options.unpushed ?? [])];
  }

  shallow(): boolean {
    return this.#options.shallow ?? false;
  }

  exists(path: string): boolean {
    return this.isTracked(path) && !this.isBrokenSymlink(path);
  }

  isBrokenSymlink(path: string): boolean {
    return this.#options.brokenSymlinks?.includes(path) ?? false;
  }

  size(path: string): number {
    return this.read(path)?.length ?? 0;
  }

  read(path: string): string | undefined {
    return this.#options.files?.[path];
  }

  head(path: string, length: number): string {
    return (this.read(path) ?? "").slice(0, length);
  }
}

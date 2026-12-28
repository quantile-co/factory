// A Volume for tests: files by path, in memory.
import type { Volume } from "../../services/volume.ts";

export class FakeVolume implements Volume {
  readonly #files: Readonly<Record<string, string>>;

  constructor(files: Readonly<Record<string, string>> = {}) {
    this.#files = files;
  }

  list(directory: string): string[] {
    return Object.keys(this.#files)
      .filter((path) => path.startsWith(`${directory}/`))
      .map((path) => path.slice(directory.length + 1).split("/")[0] ?? "")
      .filter((name, index, names) => names.indexOf(name) === index)
      .sort();
  }

  read(path: string): string | undefined {
    return this.#files[path];
  }
}

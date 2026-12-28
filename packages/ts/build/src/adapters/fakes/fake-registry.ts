// A Registry for tests: it records each push and answers with one line per
// file.
import type { Registry } from "../../services/registry.ts";
import type { Checked } from "../../types/pushable.ts";

export class FakeRegistry implements Registry {
  readonly next = "A maintainer approves each staged version.";
  /** Each push, in order. */
  readonly pushes: { files: readonly Checked[]; commit: string }[] = [];

  async push(files: readonly Checked[], commit: string): Promise<string[]> {
    this.pushes.push({ files, commit });
    return files.map(({ name }) => `registry/${name}`);
  }
}

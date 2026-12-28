// A FactoryApp for tests: it records what it was asked and refuses a merge
// on request.
import type { FactoryApp } from "../../services/factory-app.ts";

export class FakeFactoryApp implements FactoryApp {
  /** Each list of commits it was asked to mark, in order. */
  readonly marked: (readonly string[])[] = [];
  /** Each commit it fast-forwarded main to, in order. */
  readonly merged: string[] = [];
  /** Commits the app refuses to fast-forward main to. */
  readonly refused = new Set<string>();

  async mark(commits: readonly string[]): Promise<void> {
    this.marked.push(commits);
  }

  async merge(sha: string): Promise<void> {
    if (this.refused.has(sha))
      throw new Error(`The factory app's renovate/merge failed (HTTP 409)`);
    this.merged.push(sha);
  }
}

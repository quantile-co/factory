// A BranchUpdater for tests: it records each fast-forward, and refuses them
// all when the test says the branch moved.
import type { BranchUpdater } from "../../services/branch-updater.ts";

export class FakeBranchUpdater implements BranchUpdater {
  readonly branch = "main";
  /** Each commit the branch was asked to move to, in order. */
  readonly updates: string[] = [];
  readonly #moved: boolean;

  constructor(moved = false) {
    this.#moved = moved;
  }

  async fastForward(sha: string): Promise<boolean> {
    this.updates.push(sha);
    return !this.#moved;
  }
}

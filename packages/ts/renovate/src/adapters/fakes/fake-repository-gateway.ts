// A RepositoryGateway for tests: branches and the result of Check on each
// commit, in memory. A dispatched Check starts at once and ends as scripted.
import type { RepositoryGateway } from "../../services/repository-gateway.ts";
import type { BranchCommit } from "../../types/upgrade.ts";

export interface FakeCheck {
  /** How the Check workflow ends; undefined means no run ever starts. */
  readonly conclusion?: string;
  /** How the factory app's All ends; undefined means it never reports. */
  readonly all?: string;
}

export class FakeRepositoryGateway implements RepositoryGateway {
  /** The update branches, with their head commits. */
  heads: BranchCommit[] = [];
  /** What Check does on each commit; a commit not listed passes both. */
  readonly checks = new Map<string, FakeCheck>();
  /** The commits that already have a Check run, by run ID. */
  readonly runs: string[] = [];
  /** Each branch Check was dispatched on, in order. */
  readonly dispatched: string[] = [];
  readonly deleted: string[] = [];

  #check(sha: string): FakeCheck {
    return this.checks.get(sha) ?? { conclusion: "success", all: "success" };
  }

  async branches(): Promise<BranchCommit[]> {
    return [...this.heads];
  }

  async dispatch(branch: string): Promise<void> {
    this.dispatched.push(branch);
  }

  // A run exists once Check was dispatched on the commit's branch, or the
  // test listed one in `runs`.
  async checkRun(sha: string): Promise<number | undefined> {
    const known = this.runs.indexOf(sha);
    if (known !== -1) return known;
    if (this.#check(sha).conclusion === undefined) return undefined;
    return this.runs.push(sha) - 1;
  }

  async conclusion(run: number): Promise<string | undefined> {
    return this.#check(this.runs[run] ?? "").conclusion;
  }

  async all(sha: string): Promise<string | undefined> {
    return this.#check(sha).all;
  }

  async deleteBranch(branch: string): Promise<void> {
    this.deleted.push(branch);
  }

  runUrl(run: number): string {
    return `https://github.test/runs/${run}`;
  }
}

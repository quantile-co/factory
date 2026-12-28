// The hosted repository, as Renovate's job uses it: its update branches and
// the Check runs on their commits.
import type { BranchCommit } from "../types/upgrade.ts";

export interface RepositoryGateway {
  /** Every branch under renovate/, with its head commit. */
  readonly branches: () => Promise<BranchCommit[]>;
  /** Start the Check workflow on a branch. */
  readonly dispatch: (branch: string) => Promise<void>;
  /** The ID of the dispatched Check run on a commit; undefined before one starts. */
  readonly checkRun: (sha: string) => Promise<number | undefined>;
  /** How a workflow run ended, such as `success`; undefined while it runs. */
  readonly conclusion: (run: number) => Promise<string | undefined>;
  /** How the factory app's All ended on a commit; undefined until it has. */
  readonly all: (sha: string) => Promise<string | undefined>;
  readonly deleteBranch: (branch: string) => Promise<void>;
  /** Where a person reads a workflow run. */
  readonly runUrl: (run: number) => string;
}

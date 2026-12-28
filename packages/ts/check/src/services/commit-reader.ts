// What Check squared reads about a pushed commit, as the quantile-factory
// app in that commit's repository.
import type { Commit } from "../types/commit.ts";

/** The All job of the commit's own check.yaml run. */
export type CiState = "passed" | "pending" | "failed";

/** How a commit compares with the default branch. */
export interface Comparison {
  /** GitHub's word for it: ahead, identical, behind or diverged. */
  readonly status: string;
  /** Paths changed since the default branch, including renamed-from paths. */
  readonly files: readonly string[];
  readonly commits: readonly Commit[];
  /** GitHub listed only part of the changed files. */
  readonly partialFiles: boolean;
  /** GitHub listed only part of the commits. */
  readonly partialCommits: boolean;
}

/** One commit and the files it changes. */
export interface CommitChange {
  readonly commit: Commit;
  /** Paths the commit changes, including renamed-from paths. */
  readonly files: readonly string[];
  /** GitHub listed only part of the changed files. */
  readonly partial: boolean;
}

export interface CommitReader {
  /** The titles of the app's successful marks on a commit, by mark name. */
  readonly marks: (sha: string) => Promise<ReadonlyMap<string, string>>;
  /**
   * Whether the All job of a check.yaml run on this exact commit passed. A
   * commit status named All fails the commit: only that job may report All.
   */
  readonly ci: (sha: string) => Promise<CiState>;
  /** Undefined when the commit is not in the repository. */
  readonly compare: (sha: string) => Promise<Comparison | undefined>;
  /** Undefined when the commit is not in the repository. */
  readonly commit: (sha: string) => Promise<CommitChange | undefined>;
  /**
   * The default branch's factory.json, never the evaluated change's, so a
   * change cannot unprotect what it edits. Undefined without the file.
   */
  readonly config: () => Promise<string | undefined>;
  /** Whether `login` is an active owner of the organization. */
  readonly isOwner: (login: string) => Promise<boolean>;
}

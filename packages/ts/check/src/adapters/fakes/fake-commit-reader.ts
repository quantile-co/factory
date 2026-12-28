// A CommitReader for tests: one repository whose pushed commits all compare
// with the default branch the same way. It never shows a check run posted
// during the test, as GitHub often does not for a moment.
import type {
  CiState,
  CommitChange,
  CommitReader,
  Comparison,
} from "../../services/commit-reader.ts";
import type { Commit } from "../../types/commit.ts";
import { githubActionsBot } from "../../types/commit.ts";

export const head = "c0ffee".padEnd(40, "0");

/** A person's signed commit. */
export const person: Commit = {
  sha: head,
  author: { login: "aj-welch", id: 1 },
  committer: { login: "aj-welch" },
  commit: { verification: { verified: true } },
};

/** A commit made with a workflow's job token, as github-actions[bot]. */
export const jobTokenCommit: Commit = {
  ...person,
  author: { ...githubActionsBot },
  committer: { login: "web-flow" },
};

export interface FakeCommitReaderOptions {
  /** What every commit changes since the default branch. */
  readonly files?: readonly string[];
  readonly commits?: readonly Commit[];
  readonly ci?: CiState;
  /** The app's marks already on a commit: mark names by SHA, or titles. */
  readonly marks?: Readonly<
    Record<string, readonly string[] | Readonly<Record<string, string>>>
  >;
  /** The default branch's factory.json; absent when undefined. */
  readonly config?: string;
  readonly status?: string;
  readonly partialFiles?: boolean;
  readonly partialCommits?: boolean;
  /** The organization's owners. */
  readonly owners?: readonly string[];
}

export class FakeCommitReader implements CommitReader {
  /** Each method called, with its argument, in order. */
  readonly calls: string[] = [];
  readonly #options: FakeCommitReaderOptions;

  constructor(options: FakeCommitReaderOptions = {}) {
    this.#options = options;
  }

  async marks(sha: string): Promise<ReadonlyMap<string, string>> {
    this.calls.push(`marks ${sha}`);
    const marks = this.#options.marks?.[sha] ?? [];
    return new Map(
      Array.isArray(marks)
        ? marks.map((name: string) => [name, ""])
        : Object.entries(marks),
    );
  }

  async ci(sha: string): Promise<CiState> {
    this.calls.push(`ci ${sha}`);
    return this.#options.ci ?? "passed";
  }

  async compare(sha: string): Promise<Comparison | undefined> {
    this.calls.push(`compare ${sha}`);
    const commits = this.#options.commits ?? [person];
    if (!commits.some((commit) => commit.sha === sha)) return undefined;
    return {
      status: this.#options.status ?? "ahead",
      files: this.#options.files ?? ["README.md"],
      commits,
      partialFiles: this.#options.partialFiles ?? false,
      partialCommits: this.#options.partialCommits ?? false,
    };
  }

  async commit(sha: string): Promise<CommitChange | undefined> {
    this.calls.push(`commit ${sha}`);
    const commit = (this.#options.commits ?? [person]).find(
      (candidate) => candidate.sha === sha,
    );
    return commit === undefined
      ? undefined
      : {
          commit,
          files: this.#options.files ?? ["README.md"],
          partial: this.#options.partialFiles ?? false,
        };
  }

  async config(): Promise<string | undefined> {
    this.calls.push("config");
    return this.#options.config;
  }

  async isOwner(login: string): Promise<boolean> {
    this.calls.push(`isOwner ${login}`);
    return (this.#options.owners ?? ["aj-welch"]).includes(login);
  }
}

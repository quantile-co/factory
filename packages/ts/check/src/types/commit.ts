// The commits Check squared reads, as GitHub's REST API describes them.

/** The account GitHub records for commits made with a workflow's job token. */
export const githubActionsBot = {
  login: "github-actions[bot]",
  id: 41_898_282,
} as const;

export interface Commit {
  readonly sha: string;
  readonly author: { readonly login: string; readonly id: number } | null;
  readonly committer: { readonly login: string } | null;
  readonly commit: { readonly verification: { readonly verified: boolean } };
}

/**
 * A commit made through the API with a workflow's job token: GitHub signed
 * it (committer web-flow) as github-actions[bot]. Any workflow in the
 * repository can make one, so only the factory app's Renovate mark tells
 * Renovate's commits apart.
 */
export function isJobTokenCommit(commit: Commit): boolean {
  return (
    commit.commit.verification.verified &&
    commit.author?.login === githubActionsBot.login &&
    commit.author.id === githubActionsBot.id &&
    commit.committer?.login === "web-flow"
  );
}

/** What a pushed commit changes since the default branch. */
export interface Change {
  /** Paths changed since the default branch, including renamed-from paths. */
  readonly files: readonly string[];
  readonly commits: readonly Commit[];
  /** Commits the factory app marked as made by Renovate's main workflow. */
  readonly marked: ReadonlySet<string>;
  /** GitHub returned only part of the comparison. */
  readonly truncated: boolean;
  /**
   * The default branch's factory.json paths: empty without the file,
   * undefined when the file is invalid.
   */
  readonly protectedPaths: readonly string[] | undefined;
}

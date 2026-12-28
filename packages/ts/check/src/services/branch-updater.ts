// Moves the default branch. Only people and the quantile-factory app may
// update main, so the app does it for Renovate's workflow.

export interface BranchUpdater {
  /** The default branch's name. */
  readonly branch: string;
  /**
   * Fast-forward the default branch to `sha`; false when the branch moved,
   * so `sha` is no longer a fast-forward.
   */
  readonly fastForward: (sha: string) => Promise<boolean>;
}

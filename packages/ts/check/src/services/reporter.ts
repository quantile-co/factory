// Posts a check's result on a commit, as the quantile-factory app. Only the
// app can post check runs under its own app ID, so each one is its own word.

export interface CheckRun {
  readonly name: string;
  /** Undefined while the check is still in progress. */
  readonly conclusion?: "success" | "failure" | "action_required";
  readonly title: string;
  readonly summary: string;
  /** Offer an organization owner the Allow button, next to the change. */
  readonly allow?: boolean;
}

export interface Reporter {
  readonly post: (sha: string, run: CheckRun) => Promise<void>;
}

/** Who this job is, from the job host, checked once when the job starts. */
export interface Identity {
  /** `owner/name`. */
  readonly repository: string;
  readonly owner: string;
  /** The workflow run's ID. */
  readonly run: string;
  /** The commit the workflow runs for. */
  readonly commit: string;
  /** The workflow file's name without `.yaml`, such as `check`. */
  readonly workflow: string;
  /** The checkout's directory. */
  readonly workspace: string;
  /** A short-lived OIDC token for `audience`, or the host's default audience. */
  readonly token: (audience?: string) => Promise<string>;
}

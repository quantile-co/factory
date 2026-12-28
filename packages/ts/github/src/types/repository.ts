/** A repository, as GitHub's REST API and webhooks describe it. */
export interface Repository {
  readonly name: string;
  /** `owner/name`. */
  readonly full_name: string;
  readonly default_branch: string;
  readonly owner: { readonly login: string };
}

// The contract between Renovate's Worker step and the factory app's Renovate
// routes: where the routes live, the audience of the step's OIDC token, and
// the body each route takes. Both sides import it, so they cannot drift.

/** The factory app's API, which Renovate's step calls. */
export const factoryApi = "https://factory-seven-gray.vercel.app/api";
/** The factory GitHub App, whose All check main requires. */
export const factoryAppId = 6260962;
/** The audience Renovate's step requests its OIDC token for. */
export const audience = "quantile-factory";
/** The most commits one call to the renovate route may mark. */
export const maxCommits = 100;

/** Each Renovate route and the JSON body it takes. */
export interface RenovateRoutes {
  /** Mark the commits Renovate just made. */
  readonly renovate: { readonly commits: readonly string[] };
  /** Fast-forward main to a renovate/batch commit that passed Check. */
  readonly "renovate/merge": { readonly sha: string };
}

const isSha = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

/** Whether an untrusted body is the renovate route's. */
export function isMarkBody(body: unknown): body is RenovateRoutes["renovate"] {
  // The body is untrusted JSON; commits stays unknown until checked.
  const commits = (body as { commits?: unknown } | null)?.commits;
  return (
    Array.isArray(commits) &&
    commits.length <= maxCommits &&
    commits.every(isSha)
  );
}

/** Whether an untrusted body is the renovate/merge route's. */
export function isMergeBody(
  body: unknown,
): body is RenovateRoutes["renovate/merge"] {
  // The body is untrusted JSON; sha stays unknown until checked.
  return isSha((body as { sha?: unknown } | null)?.sha);
}

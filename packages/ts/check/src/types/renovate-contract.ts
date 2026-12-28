// The contract between Renovate's Worker job and the factory app's Renovate
// routes: where the routes live, the audience of the job's OIDC token, which
// workflow may call, and the body each route takes. Both sides import it, so
// they cannot drift.
import { organization } from "./webhook-event.ts";

/** The factory app's API, which Renovate's job calls. */
export const factoryApi = "https://factory-seven-gray.vercel.app/api";
/** The factory GitHub App, whose All check main requires. */
export const factoryAppId = 6_260_962;
/** The audience Renovate's job requests its OIDC token for. */
export const audience = "quantile-factory";
/** The most commits one call to the renovate route may mark. */
export const maxCommits = 100;
/** GitHub's ID of the organization, which a renamed organization keeps. */
const organizationId = "215202076";

/** Each Renovate route and the JSON body it takes. */
export interface RenovateRoutes {
  /** Mark the commits Renovate just made. */
  readonly renovate: { readonly commits: readonly string[] };
  /** Fast-forward main to a renovate/batch commit that passed Check. */
  readonly "renovate/merge": { readonly sha: string };
}

const isSha = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/u.test(value);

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

/** The claims of a workflow job's OIDC token that name who is calling. */
export interface WorkflowClaims {
  readonly repository?: unknown;
  readonly repository_owner_id?: unknown;
  readonly ref?: unknown;
  readonly workflow_ref?: unknown;
  readonly job_workflow_ref?: unknown;
}

/**
 * The repository, `owner/name`, whose renovate.yaml on main these claims
 * are for; undefined for a workflow on any other branch, any other workflow
 * or another organization's repository.
 */
export function renovateRepository(claims: WorkflowClaims): string | undefined {
  const { repository } = claims;
  if (typeof repository !== "string") return undefined;
  const workflow = `${repository}/.github/workflows/renovate.yaml@refs/heads/main`;
  const ours =
    claims.repository_owner_id === organizationId &&
    repository.startsWith(`${organization}/`);
  const onMain =
    claims.ref === "refs/heads/main" &&
    claims.workflow_ref === workflow &&
    claims.job_workflow_ref === workflow;
  return ours && onMain ? repository : undefined;
}

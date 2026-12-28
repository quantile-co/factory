// GitHub's REST API for a GitHub App: the App's own JWT, an installation's
// token, and a client that calls the API as that installation in one
// repository. A failed call throws an upstream AppError that names only the
// step and the status: never a token, header or response body.
import { createPrivateKey, sign } from "node:crypto";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { Repository } from "../types/repository.ts";

const githubApi = "https://api.github.com";

const base64url = (value: string | Buffer): string =>
  Buffer.from(value).toString("base64url");

/** GitHub answered a request with a failure status. */
export class GitHubError extends AppError {
  readonly status: number;

  constructor(step: string, status: number) {
    super("upstream", `GitHub ${step} request failed with ${status}`);
    this.name = "GitHubError";
    this.status = status;
  }
}

/** Whether `error` is GitHub answering with one of `statuses`. */
export function isGitHubStatus(
  error: unknown,
  ...statuses: readonly number[]
): boolean {
  return error instanceof GitHubError && statuses.includes(error.status);
}

/** A ten-minute JWT that authenticates as the GitHub App itself. */
export function appJwt(appId: string, privateKey: string, now: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }),
  );
  const unsigned = `${header}.${claims}`;
  const signature = sign(
    "sha256",
    Buffer.from(unsigned),
    createPrivateKey(privateKey),
  );
  return `${unsigned}.${base64url(signature)}`;
}

function githubHeaders(authorization: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: authorization,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

/**
 * Creates an installation token, limited to `repositories` when given; GitHub
 * sets its one-hour expiry.
 */
async function installationToken(
  jwt: string,
  installationId: number,
  request: typeof fetch,
  repositories?: readonly string[],
): Promise<{ token: string; expires_at: string }> {
  const response = await request(
    `${githubApi}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: githubHeaders(`Bearer ${jwt}`),
      body: repositories ? JSON.stringify({ repositories }) : undefined,
    },
  );
  if (!response.ok) throw new GitHubError("token", response.status);
  // GitHub documents this response shape for a successful token request.
  return (await response.json()) as { token: string; expires_at: string };
}

/** Calls the GitHub REST API as one installation; throws a GitHubError. */
export type GitHub = (
  path: string,
  init?: { readonly method?: string; readonly body?: string },
) => Promise<unknown>;

/** The API as the App's installation in one repository. */
export interface Installation {
  readonly github: GitHub;
  readonly repository: Repository;
}

/** A client that acts as `installationId`, limited to `repositoryName`. */
export async function installationClient(
  jwt: string,
  installationId: number,
  repositoryName: string,
  request: typeof fetch,
): Promise<GitHub> {
  const { token } = await installationToken(jwt, installationId, request, [
    repositoryName,
  ]);
  return async (path, init = {}) => {
    const response = await request(`${githubApi}${path}`, {
      ...init,
      headers: githubHeaders(`token ${token}`),
    });
    if (!response.ok) throw new GitHubError(path, response.status);
    const data: unknown = await response.json();
    return data;
  };
}

/**
 * The App's installation in `repository`, `owner/name`, found through the
 * API: for a caller that knows only the repository's name.
 */
export async function repositoryInstallation(
  jwt: string,
  repository: string,
  request: typeof fetch,
): Promise<Installation> {
  const installation = await request(
    `${githubApi}/repos/${repository}/installation`,
    { headers: githubHeaders(`Bearer ${jwt}`) },
  );
  if (!installation.ok)
    throw new GitHubError("installation", installation.status);
  // GitHub documents this response shape for a repository installation.
  const { id } = (await installation.json()) as { id: number };
  const github = await installationClient(
    jwt,
    id,
    repository.slice(repository.indexOf("/") + 1),
    request,
  );
  // GitHub documents this response shape for a repository.
  const found = (await github(`/repos/${repository}`)) as Repository;
  return { github, repository: found };
}

/** Whether `login` is an active owner of `organization`. */
export async function isOwner(
  github: GitHub,
  organization: string,
  login: string,
): Promise<boolean> {
  try {
    // GitHub documents this response shape for an organization membership.
    const { role, state } = (await github(
      `/orgs/${organization}/memberships/${encodeURIComponent(login)}`,
    )) as { role: string; state: string };
    return role === "admin" && state === "active";
  } catch (error) {
    if (isGitHubStatus(error, 404)) return false;
    throw error;
  }
}

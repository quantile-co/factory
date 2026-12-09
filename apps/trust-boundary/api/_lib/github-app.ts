import { createPrivateKey, sign } from "node:crypto";

export const githubApi = "https://api.github.com";
export const organization = "quantile-co";

const base64url = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url");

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

export function githubHeaders(authorization: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: authorization,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export class GitHubFailure extends Error {
  readonly status: number;

  constructor(step: string, status: number) {
    // Only the step and status: never a token, header or response body.
    super(`GitHub ${step} request failed with ${status}`);
    this.status = status;
  }
}

/**
 * Creates an installation token, limited to `repositories` when given; GitHub
 * sets its one-hour expiry.
 */
export async function installationToken(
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
  if (!response.ok) throw new GitHubFailure("token", response.status);
  // GitHub documents this response shape for a successful token request.
  return (await response.json()) as { token: string; expires_at: string };
}

import { createPublicKey, verify } from "node:crypto";
import { audience } from "@quantile-co/factory-shared/features/renovate/types";
import {
  appJwt,
  type GitHubEnv,
  GitHubFailure,
  githubApi,
  githubHeaders,
  installationClient,
  type Repository,
} from "@/features/github/server/githubService.ts";
import {
  type Connect,
  markCommits,
  mergeBatch,
  type Reply,
} from "@/features/renovate/server/renovateService.ts";

const issuer = "https://token.actions.githubusercontent.com";
const quantileCoId = "215202076";
interface Claims {
  readonly iss?: unknown;
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly nbf?: unknown;
  readonly repository?: unknown;
  readonly repository_owner_id?: unknown;
  readonly ref?: unknown;
  readonly workflow_ref?: unknown;
  readonly job_workflow_ref?: unknown;
}

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const decode = (part: string): unknown =>
  JSON.parse(Buffer.from(part, "base64url").toString());

/** The token's claims if GitHub Actions signed it and it is current. */
async function verified(
  token: string,
  request: typeof fetch,
  now: number,
): Promise<Claims | undefined> {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [header, payload, signature] = parts;
  let kid: unknown;
  let claims: Claims;
  try {
    // A JWT header is a JSON object; unknown fields are checked below.
    const parsed = decode(header) as { alg?: unknown; kid?: unknown };
    if (parsed.alg !== "RS256") return undefined;
    kid = parsed.kid;
    // A JWT payload is a JSON object, and Claims leaves every field unknown.
    claims = decode(payload) as Claims;
  } catch {
    return undefined;
  }
  const response = await request(`${issuer}/.well-known/jwks`);
  if (!response.ok) throw new GitHubFailure("jwks", response.status);
  // GitHub publishes its Actions signing keys as a JWK set.
  const { keys } = (await response.json()) as {
    keys: (JsonWebKey & { kid?: string })[];
  };
  const key = keys.find((candidate) => candidate.kid === kid);
  if (
    key === undefined ||
    !verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      createPublicKey({ key, format: "jwk" }),
      Buffer.from(signature, "base64url"),
    )
  )
    return undefined;
  const current =
    claims.iss === issuer &&
    claims.aud === audience &&
    typeof claims.exp === "number" &&
    claims.exp > now &&
    (claims.nbf === undefined ||
      (typeof claims.nbf === "number" && claims.nbf <= now + 60));
  return current ? claims : undefined;
}

/**
 * Wraps a route that only Renovate's workflow may call: it checks the job's
 * GitHub OIDC token, parses the JSON body and passes `handle` a way to call
 * GitHub as the quantile-factory app in the calling repository. Only
 * renovate.yaml on main of a quantile-co repository gets through: a workflow
 * on any other branch, or any other workflow, gets 403.
 */
function renovateRoute(
  handle: (body: unknown, connect: Connect, appId: string) => Promise<Reply>,
) {
  return async (
    request: Request,
    env: GitHubEnv,
    request_: typeof fetch = fetch,
    now = Math.floor(Date.now() / 1000),
  ): Promise<Response> => {
    const appId = env.QUANTILE_FACTORY_GITHUB_APP_ID ?? "";
    const privateKey = env.QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY ?? "";
    if (appId === "" || privateKey === "")
      return json(500, { error: "Not configured" });
    const bearer = /^Bearer (\S+)$/.exec(
      request.headers.get("authorization") ?? "",
    );

    try {
      const claims =
        bearer === null ? undefined : await verified(bearer[1], request_, now);
      if (claims === undefined) return json(401, { error: "Invalid token" });
      const { repository } = claims;
      const workflow = `${String(repository)}/.github/workflows/renovate.yaml@refs/heads/main`;
      if (
        claims.repository_owner_id !== quantileCoId ||
        typeof repository !== "string" ||
        !repository.startsWith("quantile-co/") ||
        claims.ref !== "refs/heads/main" ||
        claims.workflow_ref !== workflow ||
        claims.job_workflow_ref !== workflow
      )
        return json(403, {
          error: "Only renovate.yaml on main of a quantile-co repository",
        });

      let body: unknown;
      try {
        // The body is untrusted JSON; each route checks what it reads.
        body = await request.json();
      } catch {
        return json(400, { error: "Expected JSON" });
      }

      const connect: Connect = async () => {
        const jwt = appJwt(appId, privateKey, now);
        const installation = await request_(
          `${githubApi}/repos/${repository}/installation`,
          { headers: githubHeaders(`Bearer ${jwt}`) },
        );
        if (!installation.ok)
          throw new GitHubFailure("installation", installation.status);
        // GitHub documents this response shape for a repository installation.
        const { id } = (await installation.json()) as { id: number };
        const { github } = await installationClient(
          jwt,
          id,
          repository.slice("quantile-co/".length),
          request_,
        );
        // GitHub documents this response shape for a repository.
        const repo = (await github(`/repos/${repository}`)) as Repository;
        return { github, repo };
      };
      const { status, body: reply } = await handle(body, connect, appId);
      return json(status, reply);
    } catch (error) {
      if (!(error instanceof GitHubFailure)) throw error;
      // No token, header or body reaches logs or spans.
      console.error(error.message);
      return json(502, { error: "GitHub request failed" });
    }
  };
}

/**
 * Renovate's workflow on main calls this with the commits Renovate just made;
 * markCommits gives each dependency-only job-token commit the Renovate mark.
 */
export const markRenovateCommits = renovateRoute(markCommits);

/**
 * Renovate's workflow on main calls this with a renovate/batch commit that
 * passed Check; mergeBatch fast-forwards main to it.
 */
export const mergeRenovateBatch = renovateRoute(mergeBatch);

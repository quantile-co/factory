// GitHub Actions' OIDC tokens: a workflow job proves which repository, ref
// and workflow it runs for with a JWT that GitHub signs.
import { createPublicKey, verify } from "node:crypto";
import { GitHubError } from "./github-client.ts";

const issuer = "https://token.actions.githubusercontent.com";

/** A verified token's claims; each caller checks the ones it relies on. */
export interface OidcClaims {
  readonly repository?: unknown;
  readonly repository_owner_id?: unknown;
  readonly ref?: unknown;
  readonly workflow_ref?: unknown;
  readonly job_workflow_ref?: unknown;
}

interface Claims extends OidcClaims {
  readonly iss?: unknown;
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly nbf?: unknown;
}

const decode = (part: string): unknown =>
  JSON.parse(Buffer.from(part, "base64url").toString());

/**
 * The token's claims if GitHub Actions signed it for `audience` and it is
 * current at `now`, in seconds; undefined for any other token.
 */
export async function verifyActionsToken(
  token: string,
  audience: string,
  request: typeof fetch,
  now: number,
): Promise<OidcClaims | undefined> {
  const [header, payload, signature, extra] = token.split(".");
  if (
    header === undefined ||
    payload === undefined ||
    signature === undefined ||
    extra !== undefined
  )
    return undefined;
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
  if (!response.ok) throw new GitHubError("jwks", response.status);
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

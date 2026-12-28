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

interface Jwt {
  /** The header and payload as sent, which the signature covers. */
  readonly signed: string;
  readonly signature: string;
  readonly kid: unknown;
  readonly claims: Claims;
}

/** The parts of an RS256 JWT; undefined for anything else. */
function parse(token: string): Jwt | undefined {
  const [header, payload, signature, extra] = token.split(".");
  if (
    header === undefined ||
    payload === undefined ||
    signature === undefined ||
    extra !== undefined
  )
    return undefined;
  try {
    // A JWT header is a JSON object; unknown fields are checked by the caller.
    const parsed = decode(header) as { alg?: unknown; kid?: unknown };
    if (parsed.alg !== "RS256") return undefined;
    return {
      signed: `${header}.${payload}`,
      signature,
      kid: parsed.kid,
      // A JWT payload is a JSON object, and Claims leaves every field unknown.
      claims: decode(payload) as Claims,
    };
  } catch {
    return undefined;
  }
}

/** Whether `now`, in seconds, is inside the token's lifetime, with a minute's skew. */
function isCurrent({ exp, nbf }: Claims, now: number): boolean {
  if (typeof exp !== "number" || exp <= now) return false;
  return nbf === undefined || (typeof nbf === "number" && nbf <= now + 60);
}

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
  const jwt = parse(token);
  if (jwt === undefined) return undefined;
  const { signed, signature, kid, claims } = jwt;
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
      Buffer.from(signed),
      createPublicKey({ key, format: "jwk" }),
      Buffer.from(signature, "base64url"),
    )
  )
    return undefined;
  const issued = claims.iss === issuer && claims.aud === audience;
  return issued && isCurrent(claims, now) ? claims : undefined;
}

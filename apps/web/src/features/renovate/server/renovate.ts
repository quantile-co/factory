import { createHash, timingSafeEqual } from "node:crypto";
import {
  appJwt,
  GitHubFailure,
  githubApi,
  githubHeaders,
  installationToken,
  organization,
} from "@/features/github/server/github.ts";

/** The quantile-renovate GitHub App. */
export const renovateAppId = "6128963";
// Namespace refreshes the injected header this long before the token expires.
const refreshMargin = 600;

export interface RenovateTokenEnv {
  // process.env, which also holds Vercel's own variables.
  readonly [name: string]: string | undefined;
  /** The app's PEM private key. */
  readonly QUANTILE_RENOVATE_GITHUB_APP_PRIVATE_KEY?: string;
  /** Hex SHA-256 of the API key Namespace sends; the key itself stays in Vault. */
  readonly QUANTILE_RENOVATE_ENDPOINT_KEY_SHA256?: string;
}

function authorized(request: Request, expectedSha256: string) {
  const key = request.headers.get("x-api-key") ?? "";
  const actual = createHash("sha256").update(key).digest();
  const expected = Buffer.from(expectedSha256, "hex");
  return (
    key !== "" &&
    expected.length === actual.length &&
    timingSafeEqual(actual, expected)
  );
}

const noStore = { "Cache-Control": "no-store" };

/**
 * Answers Namespace's egress resolver with the Authorization header value for
 * github.com and api.github.com: Basic credentials that Git and the REST and
 * GraphQL APIs all accept for an installation token. Namespace caches the
 * value until max-age, so callers never see the token.
 */
export async function renovateToken(
  request: Request,
  env: RenovateTokenEnv,
  request_: typeof fetch = fetch,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const privateKey = env.QUANTILE_RENOVATE_GITHUB_APP_PRIVATE_KEY ?? "";
  const keySha256 = env.QUANTILE_RENOVATE_ENDPOINT_KEY_SHA256 ?? "";
  if (privateKey === "" || keySha256 === "")
    return new Response("Not configured\n", { status: 500, headers: noStore });
  if (!authorized(request, keySha256))
    return new Response("Unauthorized\n", { status: 401, headers: noStore });

  try {
    const jwt = appJwt(renovateAppId, privateKey, now);
    const installation = await request_(
      `${githubApi}/orgs/${organization}/installation`,
      { headers: githubHeaders(`Bearer ${jwt}`) },
    );
    if (!installation.ok)
      throw new GitHubFailure("installation", installation.status);
    // GitHub documents this response shape for an organization installation.
    const { id } = (await installation.json()) as { id: number };
    const { token, expires_at } = await installationToken(jwt, id, request_);
    const expiresIn = Math.floor(Date.parse(expires_at) / 1000) - now;
    const maxAge = Math.max(10, expiresIn - refreshMargin);
    const credentials = Buffer.from(`x-access-token:${token}`).toString(
      "base64",
    );
    return new Response(`Basic ${credentials}`, {
      headers: {
        "Content-Type": "text/plain",
        // Namespace caches by max-age; Vercel's CDN must never cache a token.
        "Cache-Control": `private, max-age=${maxAge}`,
        "Vercel-CDN-Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (!(error instanceof GitHubFailure)) throw error;
    console.error(error.message);
    return new Response("GitHub request failed\n", {
      status: 502,
      headers: noStore,
    });
  }
}

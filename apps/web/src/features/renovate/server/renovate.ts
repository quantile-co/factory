import { createPublicKey, verify } from "node:crypto";
import { isJobTokenCommit } from "@quantile-co/factory-shared/check";
import {
  appJwt,
  type GitHubEnv,
  GitHubFailure,
  githubApi,
  githubHeaders,
  installationClient,
  postCheck,
  type Repository,
  renovateMark,
} from "@/features/github/server/github.ts";

const issuer = "https://token.actions.githubusercontent.com";
/** The audience Renovate's job requests its OIDC token for. */
export const audience = "quantile-factory";
const quantileCoId = "215202076";
const maxCommits = 100;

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

const isShaList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.length <= maxCommits &&
  value.every((sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha));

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
 * Renovate's workflow on main calls this with the job's GitHub OIDC token and
 * the commits Renovate just made. Each one that GitHub signed for the job
 * token gets the quantile-factory app's Renovate mark, so Check squared lets
 * it change dependency pins without an owner. Only renovate.yaml on main of
 * a quantile-co repository can earn the mark: a workflow on any other branch,
 * or any other workflow, gets 403.
 */
export async function markRenovateCommits(
  request: Request,
  env: GitHubEnv,
  request_: typeof fetch = fetch,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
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

    let commits: unknown;
    try {
      // The body is untrusted JSON; commits stays unknown until checked.
      ({ commits } = (await request.json()) as { commits?: unknown });
    } catch {
      return json(400, { error: "Expected JSON" });
    }
    if (!isShaList(commits))
      return json(400, {
        error: `Expected {"commits": [...]} with at most ${maxCommits} full SHAs`,
      });
    if (commits.length === 0) return json(200, { marked: [] });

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

    const marked: string[] = [];
    const rejected: string[] = [];
    for (const sha of new Set(commits)) {
      let commit: Parameters<typeof isJobTokenCommit>[0] | undefined;
      try {
        // GitHub documents this response shape for a commit.
        commit = (await github(
          `/repos/${repository}/commits/${sha}`,
        )) as typeof commit;
      } catch (error) {
        // Not a commit in this repository.
        if (
          !(error instanceof GitHubFailure) ||
          ![404, 422].includes(error.status)
        )
          throw error;
      }
      if (commit === undefined || !isJobTokenCommit(commit)) {
        rejected.push(sha);
        continue;
      }
      await github(`/repos/${repository}/check-runs`, {
        method: "POST",
        body: JSON.stringify({
          name: renovateMark,
          head_sha: sha,
          conclusion: "success",
          output: {
            title: "Made by Renovate on main",
            summary:
              "Renovate's workflow on main made this commit with its job token.",
          },
        }),
      });
      await postCheck(repo, sha, appId, github);
      marked.push(sha);
    }
    return json(rejected.length === 0 ? 200 : 422, { marked, rejected });
  } catch (error) {
    if (!(error instanceof GitHubFailure)) throw error;
    // No token, header or body reaches logs or spans.
    console.error(error.message);
    return json(502, { error: "GitHub request failed" });
  }
}

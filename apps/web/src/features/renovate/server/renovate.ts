import { createPublicKey, verify } from "node:crypto";
import {
  type Commit,
  isDependencyFile,
  isJobTokenCommit,
} from "#shared/features/check/squared.ts";
import {
  appJwt,
  checkName,
  type GitHub,
  type GitHubEnv,
  GitHubFailure,
  githubApi,
  githubHeaders,
  installationClient,
  marks,
  postCheck,
  type Repository,
  renovateMark,
} from "@/features/github/server/github.ts";

const issuer = "https://token.actions.githubusercontent.com";
/** The audience Renovate's job requests its OIDC token for. */
export const audience = "quantile-factory";
const quantileCoId = "215202076";
const maxCommits = 100;
// GitHub lists at most 300 of a commit's files per page.
const maxFiles = 300;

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

type Connect = () => Promise<{ github: GitHub; repo: Repository }>;

/**
 * Wraps a route that only Renovate's workflow may call: it checks the job's
 * GitHub OIDC token, parses the JSON body and passes `handle` a way to call
 * GitHub as the quantile-factory app in the calling repository. Only
 * renovate.yaml on main of a quantile-co repository gets through: a workflow
 * on any other branch, or any other workflow, gets 403.
 */
function renovateRoute(
  handle: (body: unknown, connect: Connect, appId: string) => Promise<Response>,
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
      return await handle(body, connect, appId);
    } catch (error) {
      if (!(error instanceof GitHubFailure)) throw error;
      // No token, header or body reaches logs or spans.
      console.error(error.message);
      return json(502, { error: "GitHub request failed" });
    }
  };
}

/** What GitHub returned, or undefined when the SHA is not in the repository. */
async function found<T>(read: Promise<unknown>): Promise<T | undefined> {
  try {
    // Callers name the response shape GitHub documents for what they read.
    return (await read) as T;
  } catch (error) {
    if (!(error instanceof GitHubFailure) || ![404, 422].includes(error.status))
      throw error;
    return undefined;
  }
}

/**
 * Renovate's workflow on main calls this with the commits Renovate just made.
 * Each one that GitHub signed for the job token, and that changes only
 * dependency files, gets the quantile-factory app's Renovate mark, so Check
 * squared lets it change dependency pins without an owner. Anything else
 * Renovate changes needs an owner's Allow.
 */
export const markRenovateCommits = renovateRoute(
  async (body, connect, appId) => {
    // The body is untrusted JSON; commits stays unknown until checked.
    const commits = (body as { commits?: unknown } | null)?.commits;
    if (!isShaList(commits))
      return json(400, {
        error: `Expected {"commits": [...]} with at most ${maxCommits} full SHAs`,
      });
    if (commits.length === 0) return json(200, { marked: [] });

    const { github, repo } = await connect();
    const marked: string[] = [];
    const rejected: string[] = [];
    for (const sha of new Set(commits)) {
      // GitHub documents this response shape for a commit.
      const commit = await found<
        Commit & {
          files?: { filename: string; previous_filename?: string }[];
        }
      >(github(`/repos/${repo.full_name}/commits/${sha}?per_page=${maxFiles}`));
      const files = commit?.files ?? [];
      if (
        commit === undefined ||
        !isJobTokenCommit(commit) ||
        files.length === 0 ||
        files.length >= maxFiles ||
        !files.every(
          (file) =>
            isDependencyFile(file.filename) &&
            (file.previous_filename === undefined ||
              isDependencyFile(file.previous_filename)),
        )
      ) {
        rejected.push(sha);
        continue;
      }
      await github(`/repos/${repo.full_name}/check-runs`, {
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
  },
);

/**
 * Renovate's workflow on main calls this with a renovate/batch commit that
 * passed Check. Only people and this app may update main (#213), so the app
 * fast-forwards main to the commit, and only when every new commit is one
 * this app marked as Renovate's and Check squared passes on it.
 */
export const mergeRenovateBatch = renovateRoute(
  async (body, connect, appId) => {
    // The body is untrusted JSON; sha stays unknown until checked.
    const sha = (body as { sha?: unknown } | null)?.sha;
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha))
      return json(400, { error: 'Expected {"sha": "..."} with a full SHA' });

    const { github, repo } = await connect();
    const main = encodeURIComponent(repo.default_branch);
    // GitHub documents this response shape for a commit comparison.
    const compare = await found<{
      status: string;
      commits: Commit[];
      total_commits: number;
    }>(
      github(`/repos/${repo.full_name}/compare/${main}...${sha}?per_page=100`),
    );
    if (compare === undefined)
      return json(422, { error: `${sha} is not a commit in ${repo.name}` });
    // A retry after a merge whose response was lost finds main there already.
    if (compare.status === "identical") return json(200, { merged: sha });
    if (compare.status !== "ahead")
      return json(409, {
        error: `${repo.default_branch} moved, so ${sha} is no longer a fast-forward`,
      });

    let renovate = compare.commits.length === compare.total_commits;
    for (const commit of compare.commits)
      renovate &&=
        isJobTokenCommit(commit) &&
        (await marks(repo, commit.sha, appId, github)).has(renovateMark);
    if (!renovate)
      return json(422, {
        error:
          "Every new commit must be one Renovate's workflow made and this app marked",
      });
    if ((await postCheck(repo, sha, appId, github)) !== "success")
      return json(422, { error: `${checkName} has not passed on ${sha}` });

    try {
      await github(`/repos/${repo.full_name}/git/refs/heads/${main}`, {
        method: "PATCH",
        body: JSON.stringify({ sha, force: false }),
      });
    } catch (error) {
      // GitHub refuses a ref update that is not a fast-forward.
      if (!(error instanceof GitHubFailure) || error.status !== 422)
        throw error;
      return json(409, {
        error: `${repo.default_branch} moved, so ${sha} is no longer a fast-forward`,
      });
    }
    return json(200, { merged: sha });
  },
);

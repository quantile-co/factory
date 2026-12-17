import {
  createHmac,
  createPrivateKey,
  sign,
  timingSafeEqual,
} from "node:crypto";
import {
  type Commit,
  evaluate,
  type Verdict,
} from "@quantile-co/factory-shared/check";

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

// The quantile-factory GitHub App's webhook.

/** The check that main's ruleset requires from the quantile-factory app. */
export const checkName = "Reward hack check";
const allow = "allow";

export interface GitHubEnv {
  // process.env, which also holds Vercel's own variables.
  readonly [name: string]: string | undefined;
  readonly QUANTILE_FACTORY_GITHUB_APP_ID?: string;
  /** The quantile-factory app's PEM private key. */
  readonly QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY?: string;
  readonly QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET?: string;
}

interface Repository {
  readonly name: string;
  readonly full_name: string;
  readonly default_branch: string;
  readonly owner: { readonly login: string };
}

interface Payload {
  action: string;
  installation: { id: number };
  repository: Repository;
  sender: { login: string; type: string };
  check_suite?: { head_sha: string };
  check_run?: { id: number; head_sha: string; app: { id: number } };
  requested_action?: { identifier: string };
}

interface CompareFile {
  filename: string;
  previous_filename?: string;
}

function signed(body: string, signature: string, secret: string) {
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  );
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const plain = (status: number, text: string) =>
  new Response(`${text}\n`, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

/**
 * Handles the quantile-factory app's webhook: posts the Reward hack check
 * on every pushed commit, and passes a held check when an organization
 * owner allows it.
 */
export async function githubWebhook(
  request: Request,
  env: GitHubEnv,
  request_: typeof fetch = fetch,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const appId = env.QUANTILE_FACTORY_GITHUB_APP_ID ?? "";
  const privateKey = env.QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY ?? "";
  const secret = env.QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET ?? "";
  if (appId === "" || privateKey === "" || secret === "")
    return plain(500, "Not configured");
  const body = await request.text();
  if (!signed(body, request.headers.get("x-hub-signature-256") ?? "", secret))
    return plain(401, "Bad signature");

  const event = request.headers.get("x-github-event") ?? "";
  // The signature proves GitHub sent this body, so it is a webhook payload.
  const payload = JSON.parse(body) as Payload;
  const { repository } = payload;
  if (repository?.owner.login !== organization) return plain(202, "Ignored");

  const headSha =
    event === "check_suite" &&
    ["requested", "rerequested"].includes(payload.action)
      ? payload.check_suite?.head_sha
      : event === "check_run" &&
          payload.action === "rerequested" &&
          String(payload.check_run?.app.id) === appId
        ? payload.check_run?.head_sha
        : undefined;
  const allowed =
    event === "check_run" &&
    payload.action === "requested_action" &&
    payload.requested_action?.identifier === allow &&
    String(payload.check_run?.app.id) === appId
      ? payload.check_run
      : undefined;
  if (headSha === undefined && allowed === undefined)
    return plain(202, "Ignored");

  try {
    const jwt = appJwt(appId, privateKey, now);
    const { token } = await installationToken(
      jwt,
      payload.installation.id,
      request_,
      [repository.name],
    );
    const github = async (
      path: string,
      init: { readonly method?: string; readonly body?: string } = {},
    ): Promise<unknown> => {
      const response = await request_(`${githubApi}${path}`, {
        ...init,
        headers: githubHeaders(`token ${token}`),
      });
      if (!response.ok) throw new GitHubFailure(path, response.status);
      const data: unknown = await response.json();
      return data;
    };
    const checkRuns = `/repos/${repository.full_name}/check-runs`;

    if (allowed !== undefined) {
      const owner = payload.sender.login;
      const isOrgOwner =
        payload.sender.type === "User" &&
        (await isOwner(owner, request_, token));
      if (!isOrgOwner)
        return plain(403, "Only an organization owner can allow");
      await github(`${checkRuns}/${allowed.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          conclusion: "success",
          output: {
            title: `Allowed by ${owner}`,
            summary: `Organization owner @${owner} allowed the change.`,
          },
        }),
      });
      return plain(200, "Allowed");
    }

    const verdict = await check(repository, String(headSha), github);
    await github(checkRuns, {
      method: "POST",
      body: JSON.stringify({
        name: checkName,
        head_sha: headSha,
        ...run(repository, String(headSha), verdict),
      }),
    });
    return plain(200, verdict.conclusion);
  } catch (error) {
    if (!(error instanceof GitHubFailure)) throw error;
    // No token, header or body reaches logs or spans.
    console.error(`${event}: ${error.message}`);
    return plain(502, "GitHub request failed");
  }
}

async function isOwner(login: string, request: typeof fetch, token: string) {
  const response = await request(
    `${githubApi}/orgs/${organization}/memberships/${encodeURIComponent(login)}`,
    { headers: githubHeaders(`token ${token}`) },
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new GitHubFailure("membership", response.status);
  // GitHub documents this response shape for an organization membership.
  const { role, state } = (await response.json()) as {
    role: string;
    state: string;
  };
  return role === "admin" && state === "active";
}

async function check(
  repository: Repository,
  headSha: string,
  github: (path: string) => Promise<unknown>,
): Promise<Verdict> {
  const base = encodeURIComponent(repository.default_branch);
  // GitHub documents this response shape for a commit comparison.
  const compare = (await github(
    `/repos/${repository.full_name}/compare/${base}...${headSha}?per_page=100`,
  )) as { files?: CompareFile[]; commits: Commit[]; total_commits: number };
  const files = (compare.files ?? []).flatMap((file) =>
    file.previous_filename === undefined
      ? [file.filename]
      : [file.filename, file.previous_filename],
  );
  return evaluate({
    files,
    commits: compare.commits,
    // GitHub lists at most 300 files and pages the commits.
    truncated:
      (compare.files ?? []).length >= 300 ||
      compare.commits.length < compare.total_commits,
  });
}

function run(repository: Repository, headSha: string, verdict: Verdict) {
  const output = { title: verdict.title, summary: verdict.summary };
  if (verdict.conclusion === "success")
    return { conclusion: "success", output };
  return {
    conclusion: "action_required",
    details_url: `https://github.com/${repository.full_name}/compare/${repository.default_branch}...${headSha}`,
    output,
    actions: [
      {
        label: "Allow",
        description: "An organization owner allows the change",
        identifier: allow,
      },
    ],
  };
}

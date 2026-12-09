import { createHmac, timingSafeEqual } from "node:crypto";
import {
  appJwt,
  GitHubFailure,
  githubApi,
  githubHeaders,
  installationToken,
  organization,
} from "./github-app.ts";
import { type Commit, evaluate, type Verdict } from "./guard.ts";

/** The check name that main's ruleset requires from the guard app. */
export const checkName = "Guard";
const approve = "approve";

export interface GuardEnv {
  readonly GUARD_APP_ID?: string;
  /** The guard app's PEM private key. */
  readonly GUARD_APP_PRIVATE_KEY?: string;
  readonly GUARD_WEBHOOK_SECRET?: string;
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
 * Handles the guard app's webhook: posts the Guard check on every pushed
 * commit, and passes a held check when an organization owner approves it.
 */
export async function guardWebhook(
  request: Request,
  env: GuardEnv,
  request_: typeof fetch = fetch,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const appId = env.GUARD_APP_ID ?? "";
  const privateKey = env.GUARD_APP_PRIVATE_KEY ?? "";
  const secret = env.GUARD_WEBHOOK_SECRET ?? "";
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
  const approval =
    event === "check_run" &&
    payload.action === "requested_action" &&
    payload.requested_action?.identifier === approve &&
    String(payload.check_run?.app.id) === appId
      ? payload.check_run
      : undefined;
  if (headSha === undefined && approval === undefined)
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

    if (approval !== undefined) {
      const approver = payload.sender.login;
      const owner =
        payload.sender.type === "User" &&
        (await isOwner(approver, request_, token));
      if (!owner) return plain(403, "Only an organization owner can approve");
      await github(`${checkRuns}/${approval.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          conclusion: "success",
          output: {
            title: `Approved by ${approver}`,
            summary: `Organization owner @${approver} approved the guarded change.`,
          },
        }),
      });
      return plain(200, "Approved");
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
    // Vercel's own logs only; no token, header or body is logged.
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
        label: "Approve",
        description: "An organization owner approves",
        identifier: approve,
      },
    ],
  };
}

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  actionsAppId,
  allow,
  allowedMark,
  appJwt,
  ciCheck,
  type GitHubEnv,
  GitHubFailure,
  installationClient,
  isOwner,
  organization,
  postCheck,
  type Repository,
} from "@/features/github/server/githubService.ts";

interface Payload {
  readonly action: string;
  readonly installation: { readonly id: number };
  readonly repository: Repository;
  readonly sender: { readonly login: string; readonly type: string };
  readonly check_suite?: { readonly head_sha: string };
  readonly check_run?: {
    readonly id: number;
    readonly name: string;
    readonly head_sha: string;
    readonly app: { readonly id: number };
  };
  readonly requested_action?: { readonly identifier: string };
  // A status event.
  readonly sha?: string;
  readonly context?: string;
}

/** The commit an event asks Check squared to evaluate, if any. */
function evaluatedSha(event: string, payload: Payload, appId: string) {
  const { action, check_run: checkRun } = payload;
  if (event === "check_suite" && ["requested", "rerequested"].includes(action))
    return payload.check_suite?.head_sha;
  if (
    event === "check_run" &&
    action === "rerequested" &&
    String(checkRun?.app.id) === appId
  )
    return checkRun?.head_sha;
  // Evaluate again when an All job finishes or a status named All appears.
  if (
    event === "check_run" &&
    action === "completed" &&
    checkRun?.app.id === actionsAppId &&
    checkRun.name === ciCheck
  )
    return checkRun.head_sha;
  if (event === "status" && payload.context === ciCheck) return payload.sha;
  return undefined;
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
 * Handles the quantile-factory app's webhook: evaluates Check squared on every
 * pushed commit and again when its All job finishes or a status named All
 * appears, and marks a held commit allowed when an organization owner allows
 * it.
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

  const headSha = evaluatedSha(event, payload, appId);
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
    const { token, github } = await installationClient(
      appJwt(appId, privateKey, now),
      payload.installation.id,
      repository.name,
      request_,
    );

    if (allowed !== undefined) {
      const owner = payload.sender.login;
      const isOrgOwner =
        payload.sender.type === "User" &&
        (await isOwner(owner, request_, token));
      if (!isOrgOwner)
        return plain(403, "Only an organization owner can allow");
      const title = `Allowed by ${owner}`;
      await github(`/repos/${repository.full_name}/check-runs`, {
        method: "POST",
        body: JSON.stringify({
          name: allowedMark,
          head_sha: allowed.head_sha,
          conclusion: "success",
          output: {
            title,
            summary: `Organization owner @${owner} allowed the change to files that could game the checks.`,
          },
        }),
      });
      await postCheck(repository, allowed.head_sha, appId, github, title);
      return plain(200, "Allowed");
    }

    return plain(
      200,
      await postCheck(repository, String(headSha), appId, github),
    );
  } catch (error) {
    if (!(error instanceof GitHubFailure)) throw error;
    // No token, header or body reaches logs or spans.
    console.error(`${event}: ${error.message}`);
    return plain(502, "GitHub request failed");
  }
}

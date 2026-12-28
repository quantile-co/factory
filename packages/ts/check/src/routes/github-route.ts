// POST /api/github: the quantile-factory GitHub App's webhook. It evaluates
// Check squared on every pushed commit, and again when its All job finishes
// or a status named All appears, and marks a held commit allowed when an
// organization owner allows it.
import {
  webhookEnv,
  type WebhookEnv,
} from "@quantile-co/factory-config/adapters/web-env.ts";
import {
  appJwt,
  installationClient,
} from "@quantile-co/factory-github/adapters/github-client.ts";
import { isSignedWebhook } from "@quantile-co/factory-github/adapters/webhook-signature.ts";
import { errorReply, plain } from "../adapters/error-response.ts";
import { GitHubCommitReader } from "../adapters/github-commit-reader.ts";
import { GitHubReporter } from "../adapters/github-reporter.ts";
import { allow, evaluate } from "../services/evaluate.ts";
import {
  allowedSha,
  evaluatedSha,
  organization,
  type WebhookPayload,
} from "../types/webhook-event.ts";

export async function githubRoute(
  request: Request,
  env: WebhookEnv | undefined = webhookEnv(),
  fetcher: typeof fetch = fetch,
  now: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (env === undefined) return plain(500, "Not configured");
  const body = await request.text();
  const signature = request.headers.get("x-hub-signature-256") ?? "";
  if (!isSignedWebhook(body, signature, env.webhookSecret))
    return plain(401, "Bad signature");

  const event = request.headers.get("x-github-event") ?? "";
  // The signature proves GitHub sent this body, so it is a webhook payload.
  const payload = JSON.parse(body) as WebhookPayload;
  const { repository } = payload;
  if (repository?.owner.login !== organization) return plain(202, "Ignored");
  const allowed = allowedSha(event, payload, env.appId);
  const pushed = evaluatedSha(event, payload, env.appId);
  if (allowed === undefined && pushed === undefined)
    return plain(202, "Ignored");

  try {
    const github = await installationClient(
      appJwt(env.appId, env.privateKey, now),
      payload.installation.id,
      repository.name,
      fetcher,
    );
    const deps = {
      reader: new GitHubCommitReader(github, repository, env.appId),
      reporter: new GitHubReporter(github, repository),
    };
    if (allowed !== undefined) {
      await allow(deps, allowed, payload.sender);
      return plain(200, "Allowed");
    }
    return plain(200, await evaluate(deps, String(pushed)));
  } catch (error) {
    const { status, message } = errorReply(error, (logged) => {
      console.error(`${event}: ${logged}`);
    });
    return plain(status, message);
  }
}

export async function POST(request: Request): Promise<Response> {
  return githubRoute(request);
}

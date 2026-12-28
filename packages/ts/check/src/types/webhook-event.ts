// The webhook deliveries Check squared reads from GitHub.
import type { Repository } from "@quantile-co/factory-github/types/repository.ts";
import { allowAction, ciCheck } from "./mark.ts";

/** The organization whose repositories the quantile-factory app serves. */
export const organization = "quantile-co";
/** GitHub Actions' own app, which reports workflow jobs as check runs. */
const actionsAppId = 15_368;

export interface WebhookPayload {
  readonly action: string;
  readonly installation: { readonly id: number };
  readonly repository?: Repository;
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
export function evaluatedSha(
  event: string,
  payload: WebhookPayload,
  appId: string,
): string | undefined {
  const { action } = payload;
  if (event === "check_suite" && ["requested", "rerequested"].includes(action))
    return payload.check_suite?.head_sha;
  if (event === "check_run") return evaluatedRunSha(payload, appId);
  // Evaluate again when a status named All appears.
  if (event === "status" && payload.context === ciCheck) return payload.sha;
  return undefined;
}

function evaluatedRunSha(
  payload: WebhookPayload,
  appId: string,
): string | undefined {
  const { action, check_run: checkRun } = payload;
  if (action === "rerequested" && String(checkRun?.app.id) === appId)
    return checkRun?.head_sha;
  // Evaluate again when an All job finishes.
  if (
    action === "completed" &&
    checkRun?.app.id === actionsAppId &&
    checkRun.name === ciCheck
  )
    return checkRun.head_sha;
  return undefined;
}

/** The commit whose Allow button the sender clicked, if the event is that. */
export function allowedSha(
  event: string,
  payload: WebhookPayload,
  appId: string,
): string | undefined {
  return event === "check_run" &&
    payload.action === "requested_action" &&
    payload.requested_action?.identifier === allowAction &&
    String(payload.check_run?.app.id) === appId
    ? payload.check_run?.head_sha
    : undefined;
}

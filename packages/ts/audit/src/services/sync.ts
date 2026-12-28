// Bring the tracking issue in line with the open Code Quality findings: one
// issue, open while there are findings and closed once there are none.
import { byNumber } from "../types/finding.ts";
import { title, trackingBody, trackingState } from "../types/tracking-issue.ts";
import type { QualityTracker } from "./quality-tracker.ts";

export interface SyncDeps {
  readonly tracker: QualityTracker;
}

/** What `sync` did to the tracking issue. */
export type Synced =
  | "created"
  | "updated"
  | "closed"
  | "reopened"
  | "unchanged";

/** `dashboard` is the repository's Security and quality page. */
export async function sync(
  { tracker }: SyncDeps,
  dashboard: string,
): Promise<Synced> {
  // Read every finding before touching an issue, so a failed read changes
  // nothing.
  const findings = byNumber(await tracker.findings());
  const body = trackingBody(findings, dashboard);
  const state = trackingState(findings);
  const issue = await tracker.issue();
  if (issue === undefined) {
    if (state === "closed") return "unchanged";
    await tracker.create(title, body);
    return "created";
  }
  if (issue.body === body && issue.state === state) return "unchanged";
  await tracker.update(issue.number, body, state);
  if (issue.state === state) return "updated";
  return state === "closed" ? "closed" : "reopened";
}

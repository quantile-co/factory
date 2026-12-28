// Where a repository's Code Quality findings and their tracking issue live.
import type { Finding } from "../types/finding.ts";
import type { IssueState, TrackingIssue } from "../types/tracking-issue.ts";

export interface QualityTracker {
  /** Every open finding; fails rather than return part of the list. */
  readonly findings: () => Promise<Finding[]>;
  /** The tracking issue, open or closed, if Audit ever created one. */
  readonly issue: () => Promise<TrackingIssue | undefined>;
  /** Open the tracking issue. */
  readonly create: (title: string, body: string) => Promise<void>;
  /** Replace issue `number`'s body, and close or reopen it to match `state`. */
  readonly update: (
    number: number,
    body: string,
    state: IssueState,
  ) => Promise<void>;
}

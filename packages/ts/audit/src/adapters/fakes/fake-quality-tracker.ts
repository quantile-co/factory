// A QualityTracker for tests: the findings and the tracking issue in memory.
import type { QualityTracker } from "../../services/quality-tracker.ts";
import type { Finding } from "../../types/finding.ts";
import type { IssueState, TrackingIssue } from "../../types/tracking-issue.ts";

export class FakeQualityTracker implements QualityTracker {
  /** The open findings, in the order GitHub lists them. */
  open: Finding[] = [];
  /** The tracking issue, once one exists. */
  tracked: TrackingIssue | undefined;
  /** Each write, in order. */
  readonly writes: string[] = [];
  /** Fail when the findings are read. */
  failing = false;

  async findings(): Promise<Finding[]> {
    if (this.failing) throw new Error("findings failed");
    return [...this.open];
  }

  async issue(): Promise<TrackingIssue | undefined> {
    return this.tracked;
  }

  async create(title: string, body: string): Promise<void> {
    this.writes.push(`create ${title}`);
    this.tracked = { number: 42, body, state: "open" };
  }

  async update(number: number, body: string, state: IssueState): Promise<void> {
    this.writes.push(`update ${number} ${state}`);
    this.tracked = { number, body, state };
  }
}

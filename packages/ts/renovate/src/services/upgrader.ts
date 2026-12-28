// Renovate itself: one pass over the repository, and what it left behind.
import type { Candidate } from "../types/upgrade.ts";

/** One pass of Renovate. Without a batch it is a normal run. */
export interface Pass {
  /** Names the pass in the log and in its files, such as `first`. */
  readonly name: string;
  /** Rebuild exactly these updates from main as renovate/batch. */
  readonly batch?: readonly Candidate[];
}

export interface PassResult {
  /** Renovate's exit status. */
  readonly status: number;
  /** Whether the pass was stopped for running too long. */
  readonly timedOut: boolean;
  /** Renovate's log, one JSON object per line. */
  readonly log: string;
  /** The text of Renovate's report; undefined if it wrote none. */
  readonly report: string | undefined;
}

export interface Upgrader {
  readonly run: (pass: Pass) => Promise<PassResult>;
}

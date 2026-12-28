// A Reporter for tests: it keeps every check run it was asked to post.
import type { CheckRun, Reporter } from "../../services/reporter.ts";

export class FakeReporter implements Reporter {
  /** Each posted check run with its commit, in order. */
  readonly posted: (CheckRun & { readonly sha: string })[] = [];

  async post(sha: string, run: CheckRun): Promise<void> {
    this.posted.push({ sha, ...run });
  }
}

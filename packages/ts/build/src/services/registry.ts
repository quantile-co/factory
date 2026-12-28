// An outside registry a Push job pushes to. Each push takes files Sign
// passed, which the Push job already checked against their SHA-256s.
import type { Checked } from "../types/pushable.ts";

export interface Registry {
  /** Push `files` for `commit`; returns what it pushed, for the job summary. */
  readonly push: (
    files: readonly Checked[],
    commit: string,
  ) => Promise<readonly string[]>;
  /** What happens after the push, for the job summary. */
  readonly next: string;
}

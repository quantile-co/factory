// Where Amp sessions are kept: each turn as a trace, found again by the
// words of its prompt or reply, and read back by its thread.
import type { Observation } from "../types/session.ts";
import type { Media, Span } from "../types/turn.ts";

export interface TraceStore {
  /** Store one turn's spans. */
  readonly send: (spans: readonly Span[]) => Promise<void>;
  /** Store an image one of a turn's spans refers to. */
  readonly upload: (media: Media) => Promise<void>;
  /**
   * The turns whose prompt (input) or final reply (output) holds the phrase:
   * a case-insensitive, literal match.
   */
  readonly search: (
    column: "input" | "output",
    phrase: string,
    signal?: AbortSignal,
  ) => Promise<Observation[]>;
  /** Every span of a thread's turns, in no order. */
  readonly read: (threadID: string) => Promise<Observation[]>;
}

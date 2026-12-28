// A TraceStore for tests: it keeps what it was sent, answers searches from
// the rows a test gives it, and fails on request.
import type { TraceStore } from "../../services/trace-store.ts";
import type { Observation } from "../../types/session.ts";
import type { Media, Span } from "../../types/turn.ts";

export class FakeTraceStore implements TraceStore {
  /** Each turn's spans, in the order sent. */
  readonly sent: (readonly Span[])[] = [];
  /** Each image stored, in order. */
  readonly uploaded: Media[] = [];
  /** Each search asked, as `<column>:<phrase>`, in order. */
  readonly searches: string[] = [];
  /** The rows the store holds; a search matches their input or output. */
  rows: readonly Observation[] = [];
  /** When set, every call fails with it. */
  failure: Error | undefined;

  async send(spans: readonly Span[]): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    this.sent.push(spans);
  }

  async upload(media: Media): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    this.uploaded.push(media);
  }

  async search(
    column: "input" | "output",
    phrase: string,
  ): Promise<Observation[]> {
    if (this.failure !== undefined) throw this.failure;
    this.searches.push(`${column}:${phrase}`);
    const needle = phrase.toLowerCase();
    return this.rows.filter(
      (row) =>
        row.type === "AGENT" &&
        (row[column] ?? "").toLowerCase().includes(needle),
    );
  }

  async read(threadID: string): Promise<Observation[]> {
    if (this.failure !== undefined) throw this.failure;
    return this.rows.filter((row) => row.sessionId === threadID);
  }
}

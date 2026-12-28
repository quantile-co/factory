// Recording a turn: the tool calls seen while it runs, then the whole turn
// stored as one trace when it ends.
import {
  type SpanSource,
  type ToolRun,
  type Turn,
  turnSpans,
} from "../types/turn.ts";
import type { TraceStore } from "./trace-store.ts";

/** A turn that is still running. */
export interface OpenTurn {
  readonly start: number;
  readonly tools: Map<string, ToolRun>;
}

/** The turns in progress, by thread. The caller keeps one for its lifetime. */
export type OpenTurns = Map<string, OpenTurn>;

/** What a tool call started with or ended as. */
export interface ToolEvent {
  readonly threadID: string;
  readonly toolUseID: string;
  readonly tool: string;
  readonly input: unknown;
  readonly status?: string;
  readonly output?: unknown;
  readonly error?: string;
}

// A thread's turn in progress; one that starts unseen starts now.
function open(turns: OpenTurns, threadID: string, now: number): OpenTurn {
  let turn = turns.get(threadID);
  if (turn === undefined) {
    turn = { start: now, tools: new Map() };
    turns.set(threadID, turn);
  }
  return turn;
}

/** A prompt starts a thread's turn, replacing one that never ended. */
export function begin(turns: OpenTurns, threadID: string, now: number): void {
  turns.set(threadID, { start: now, tools: new Map() });
}

/** A tool call starts. */
export function toolCalled(
  turns: OpenTurns,
  event: ToolEvent,
  now: number,
): void {
  open(turns, event.threadID, now).tools.set(event.toolUseID, {
    tool: event.tool,
    input: event.input,
    start: now,
  });
}

/** A tool call ends; one whose start went unseen starts and ends now. */
export function toolEnded(
  turns: OpenTurns,
  event: ToolEvent,
  now: number,
): void {
  const turn = open(turns, event.threadID, now);
  const run = turn.tools.get(event.toolUseID);
  turn.tools.set(event.toolUseID, {
    tool: run?.tool ?? event.tool,
    input: run === undefined ? event.input : run.input,
    start: run?.start ?? now,
    end: now,
    status: event.status,
    output: event.output,
    error: event.error,
  });
}

/** The thread's turn ends: what it saw, which the caller records. */
export function end(turns: OpenTurns, threadID: string, now: number): OpenTurn {
  const turn = open(turns, threadID, now);
  turns.delete(threadID);
  return turn;
}

export interface RecordDeps {
  readonly store: TraceStore;
  readonly source: SpanSource;
}

/** Store a finished turn as one trace, then the images its tools returned. */
export async function record(deps: RecordDeps, turn: Turn): Promise<void> {
  const { spans, media } = turnSpans(turn, deps.source);
  await deps.store.send(spans);
  // An image that fails to store shows as a broken reference; the rest of
  // the turn is already stored.
  for (const item of media) await deps.store.upload(item);
}

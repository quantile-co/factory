// A thread read back from the traces of its turns, as text: what the store
// returns for each span, and the pages a read shows.
import { clip } from "./turn.ts";

/** How much of each tool result a read returns. */
const resultLimit = 4000;
/**
 * How much of a thread one read returns, in whole turns. Amp's code mode
 * cuts tool results at 256 KiB, and a page this size also fits an agent's
 * context.
 */
const pageLimit = 100_000;

/** A span as the store returns it. */
export interface Observation {
  readonly traceId: string;
  readonly startTime: string;
  readonly type: string;
  readonly name?: string | null;
  readonly input?: string | null;
  readonly output?: string | null;
  readonly level?: string | null;
  readonly sessionId?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

/** An observation's input or output: any JSON value, or a plain string. */
export function parse(text: string | null | undefined): unknown {
  if (text == null) return undefined;
  try {
    // Observation I/O is any JSON value or a plain string.
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** A value as text: a string as it is, anything else as JSON. */
export function show(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

const order = (row: Observation): string => show(row.metadata?.amp_order ?? "");

/** The thread's turns, oldest first, each with its spans in transcript order. */
function turnsOf(
  observations: readonly Observation[],
): readonly (readonly Observation[])[] {
  const traces = new Map<string, Observation[]>();
  for (const row of observations)
    traces.set(row.traceId, [...(traces.get(row.traceId) ?? []), row]);
  return [...traces.values()]
    .map((rows) => rows.sort((a, b) => order(a).localeCompare(order(b))))
    .sort((a, b) =>
      (a[0]?.startTime ?? "").localeCompare(b[0]?.startTime ?? ""),
    );
}

/** The thinking or the reply in one block of a generation's output. */
function blockLines(block: unknown): readonly string[] {
  if (typeof block !== "object" || block === null) return [];
  if ("thinking" in block && block.thinking !== "")
    return ["", `Thinking: ${show(block.thinking)}`];
  if ("text" in block) return ["", `Assistant: ${show(block.text)}`];
  return [];
}

function toolLines(row: Observation, output: unknown): readonly string[] {
  const who = row.metadata?.amp_subagent === "true" ? "Subagent tool" : "Tool";
  const status = row.metadata?.amp_status;
  const outcome = status === undefined ? "" : ` (${show(status)})`;
  return [
    "",
    `${who} ${row.name ?? ""}${outcome}: ${show(parse(row.input))}`,
    ...(output === undefined
      ? []
      : [`Result: ${clip(show(output), resultLimit)}`]),
  ];
}

/** One span of turn `number` as the lines a read shows for it. */
function rowLines(row: Observation, number: number): readonly string[] {
  const output = parse(row.output);
  if (row.type === "AGENT")
    return [
      "",
      `## Turn ${number} at ${row.startTime}`,
      "",
      `User: ${show(parse(row.input))}`,
    ];
  if (row.type === "TOOL") return toolLines(row, output);
  if (row.type !== "GENERATION" || !Array.isArray(output)) return [];
  const blocks: readonly unknown[] = output;
  return blocks.flatMap(blockLines);
}

/**
 * A thread as text, one page of whole turns from fromTurn on: each turn's
 * prompt, replies, thinking and tool calls, then how to read the next page.
 */
export function formatSession(
  threadID: string,
  observations: readonly Observation[],
  fromTurn = 1,
): string {
  if (observations.length === 0)
    return `Langfuse has no Amp session for ${threadID}. It holds sessions from orbs of Amp projects with the Langfuse secret proxy, within the plan's data access window.`;
  const turns = turnsOf(observations);
  const parent = observations.find(
    (row) => typeof row.metadata?.amp_parent_thread_id === "string",
  )?.metadata?.amp_parent_thread_id;
  const heading = `# Amp thread ${threadID}${parent === undefined ? "" : ` (child of ${show(parent)})`}`;
  if (fromTurn > turns.length)
    return `${heading}\n\nThe thread has ${turns.length} turns; there is no turn ${fromTurn}.`;
  const pages: string[] = [];
  let size = 0;
  let last = fromTurn - 1;
  for (const rows of turns.slice(fromTurn - 1)) {
    const number = last + 1;
    const turn = rows.flatMap((row) => rowLines(row, number)).join("\n");
    // Every page holds at least one turn, clipped when it alone is too big.
    if (pages.length > 0 && size + turn.length > pageLimit) break;
    pages.push(clip(turn, pageLimit));
    size += turn.length;
    last += 1;
  }
  const rest =
    last < turns.length
      ? `\n\nShowing turns ${fromTurn} to ${last} of ${turns.length}. Call read_amp_session again with fromTurn ${last + 1} for the rest.`
      : "";
  return `${heading}\n${pages.join("\n")}${rest}`;
}

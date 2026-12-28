// One Amp turn as the trace Factory keeps of it, and a thread read back from
// those traces as text. A turn is one trace: an agent span for the prompt, a
// generation span per assistant message and a tool span per tool call, named
// the way Langfuse maps OpenTelemetry attributes.

/** Tells Amp sessions apart from DSPy program traces in the same project. */
export const sessionTag = "amp-session";
/** The store rejects oversized requests; one huge tool output must not drop its turn. */
const fieldLimit = 100_000;
/** How much of each tool result a read returns. */
const resultLimit = 4000;
/**
 * How much of a thread one read returns, in whole turns. Amp's code mode
 * cuts tool results at 256 KiB, and a page this size also fits an agent's
 * context.
 */
const pageLimit = 100_000;
/** Image types the store renders in a trace. */
const mediaTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

/** The hidden note on later turns, so the agent remembers memory exists. */
export const reminder =
  "Amp memory: search_amp_sessions finds past Amp threads by keyword, and read_amp_session reads one back. Check them when earlier work, decisions or findings could help with this request.";

/** An image cut out of a tool result, stored beside the trace. */
export interface Media {
  readonly traceId: string;
  readonly observationId: string;
  readonly contentType: string;
  /** The image's bytes, in base64. */
  readonly data: string;
  /** The SHA-256 of the bytes, in base64. */
  readonly sha256Hash: string;
}

/** Where and how far into its thread a turn ran, for finding it later. */
interface TurnContext {
  readonly cwd?: string;
  readonly gitBranch?: string;
  readonly turnNumber?: number;
}

/** One tool call of a turn, as far as it has run. */
export interface ToolRun {
  readonly tool: string;
  readonly input: unknown;
  readonly start: number;
  readonly end?: number;
  readonly status?: string;
  readonly output?: unknown;
  readonly error?: string;
}

/** A block of a message's content. */
type Block =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking: string }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly toolUseID: string;
      readonly output?: unknown;
      readonly status: string;
    };

/** A message of the turn's transcript, as far as a trace reads it. */
interface Message {
  readonly role: "user" | "assistant" | "info";
  /** When the message was created, as an ISO 8601 timestamp. */
  readonly createdAt?: string;
  readonly stopReason?: string;
  readonly usage?: {
    readonly model?: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheCreationInputTokens: number | null;
    readonly cacheReadInputTokens: number | null;
  };
  readonly content: readonly Block[];
}

/** A finished turn: everything its trace is built from. */
export interface Turn {
  readonly threadID: string;
  readonly parentThreadID: string | null;
  readonly userID: string | undefined;
  /** The version of the plugin that recorded the turn. */
  readonly release: string;
  readonly prompt: string;
  readonly status: string;
  readonly start: number;
  readonly end: number;
  readonly messages: readonly Message[];
  readonly tools: ReadonlyMap<string, ToolRun>;
  readonly context?: TurnContext;
}

export interface Attribute {
  readonly key: string;
  readonly value:
    | { readonly stringValue: string }
    | {
        readonly arrayValue: {
          readonly values: readonly { readonly stringValue: string }[];
        };
      };
}

/** An OpenTelemetry span, as OTLP's JSON encoding writes it. */
export interface Span {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: 1;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly attributes: readonly Attribute[];
}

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

/** What a trace needs that is not in the turn: random IDs and image hashes. */
export interface SpanSource {
  /** A random ID of this many bytes, in hex. */
  readonly id: (bytes: number) => string;
  /** The SHA-256, in base64, of bytes given in base64. */
  readonly sha256: (base64: string) => string;
}

type Value = string | readonly string[];

const nanos = (ms: number): string => `${BigInt(Math.round(ms)) * 1_000_000n}`;

/** `text`, cut at `limit` characters with a note of how many more there were. */
function clip(text: string, limit = fieldLimit): string {
  return text.length <= limit
    ? text
    : `${text.slice(0, limit)}… [${text.length - limit} more characters]`;
}

function serialize(value: unknown): string {
  return clip(
    typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
  );
}

/** OTLP attributes for a record; an undefined value adds none. */
export function attributes(
  record: Readonly<Record<string, Value | undefined>>,
): Attribute[] {
  return Object.entries(record).flatMap(([key, value]): Attribute[] => {
    if (value === undefined) return [];
    if (typeof value === "string")
      return [{ key, value: { stringValue: value } }];
    return [
      {
        key,
        value: {
          arrayValue: { values: value.map((item) => ({ stringValue: item })) },
        },
      },
    ];
  });
}

/** A thread ID's UUIDv7 holds its creation time, which bounds a read. */
export function threadCreatedAt(threadID: string): number | undefined {
  const match = /^T-(?<high>[0-9a-f]{8})-(?<low>[0-9a-f]{4})-7/iu.exec(
    threadID,
  );
  return match
    ? Number.parseInt(`${match.groups?.high}${match.groups?.low}`, 16)
    : undefined;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Swaps each base64 image block in a tool output for a media reference, so
 * the image renders in the trace instead of filling the field with base64.
 * Returns the output unchanged when it holds no such image.
 */
function extractMedia(
  output: unknown,
  traceId: string,
  observationId: string,
  source: SpanSource,
): { output: unknown; media: Media[] } {
  const media: Media[] = [];
  if (!Array.isArray(output)) return { output, media };
  const blocks: readonly unknown[] = output;
  const swapped = blocks.map((block) => {
    if (
      !isRecord(block) ||
      block.type !== "image" ||
      typeof block.data !== "string" ||
      typeof block.mimeType !== "string" ||
      !mediaTypes.has(block.mimeType)
    )
      return block;
    const sha256Hash = source.sha256(block.data);
    media.push({
      traceId,
      observationId,
      contentType: block.mimeType,
      data: block.data,
      sha256Hash,
    });
    // Langfuse derives a media ID from the first 22 URL-safe hash characters.
    const id = sha256Hash
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .slice(0, 22);
    return {
      type: "image",
      mimeType: block.mimeType,
      data: `@@@langfuseMedia:type=${block.mimeType}|id=${id}|source=base64_data_uri@@@`,
    };
  });
  return { output: swapped, media };
}

/**
 * One trace per turn: an agent span for the prompt, a generation span per
 * assistant message, and a tool span per tool call. Tool calls absent from
 * the transcript came from a Task subagent, which reports them under its
 * parent's thread. amp_order keeps the transcript's order on read. Images
 * in tool results come back as media to store alongside the spans.
 */
export function turnSpans(
  turn: Turn,
  source: SpanSource,
): { spans: Span[]; media: Media[] } {
  const traceId = source.id(16);
  const rootId = source.id(8);
  const turnNumber = turn.context?.turnNumber;
  const shared = {
    "langfuse.trace.name": "Amp session",
    "langfuse.trace.tags": [sessionTag],
    "langfuse.session.id": turn.threadID,
    "langfuse.user.id": turn.userID,
    "langfuse.release": turn.release,
    "langfuse.trace.metadata.amp_thread_id": turn.threadID,
    "langfuse.trace.metadata.amp_parent_thread_id":
      turn.parentThreadID ?? undefined,
    "langfuse.trace.metadata.plugin_version": turn.release,
    "langfuse.trace.metadata.cwd": turn.context?.cwd,
    "langfuse.trace.metadata.git_branch": turn.context?.gitBranch,
    "langfuse.trace.metadata.turn_number":
      turnNumber === undefined ? undefined : String(turnNumber),
  };
  const spans: Span[] = [];
  const media: Media[] = [];
  let failed = false;
  const add = (
    name: string,
    start: number,
    end: number,
    record: Readonly<Record<string, Value | undefined>>,
    spanId = source.id(8),
  ): void => {
    spans.push({
      traceId,
      spanId,
      parentSpanId: rootId,
      name,
      kind: 1,
      startTimeUnixNano: nanos(start),
      endTimeUnixNano: nanos(Math.max(start, end)),
      attributes: attributes({
        ...shared,
        ...record,
        "langfuse.observation.metadata.amp_order": String(
          spans.length + 1,
        ).padStart(5, "0"),
      }),
    });
  };
  const tool = (
    run: Pick<ToolRun, "tool" | "input" | "output" | "status">,
    start: number,
    end: number,
    subagent: boolean,
  ): void => {
    const { status } = run;
    const spanId = source.id(8);
    const extracted = extractMedia(run.output, traceId, spanId, source);
    media.push(...extracted.media);
    if (status === "error") failed = true;
    // The same levels as Langfuse's pi extension: a failed tool is an
    // error, and one that never finished is a warning.
    let level: { level: string; message: string } | undefined;
    if (status === "error")
      level = { level: "ERROR", message: "Tool execution failed" };
    else if (status === "cancelled")
      level = { level: "WARNING", message: "Tool run cancelled" };
    add(
      run.tool,
      start,
      end,
      {
        "langfuse.observation.type": "tool",
        "langfuse.observation.input": serialize(run.input),
        "langfuse.observation.output":
          run.output === undefined ? undefined : serialize(extracted.output),
        "langfuse.observation.level": level?.level,
        "langfuse.observation.status_message": level?.message,
        "langfuse.observation.metadata.amp_status": status,
        "langfuse.observation.metadata.amp_subagent": subagent
          ? "true"
          : undefined,
      },
      spanId,
    );
  };

  const results = new Map<
    string,
    Extract<Block, { readonly type: "tool_result" }>
  >();
  for (const message of turn.messages)
    if (message.role === "user")
      for (const block of message.content)
        if (block.type === "tool_result") results.set(block.toolUseID, block);

  const unseen = new Map(turn.tools);
  let previous = turn.start;
  let reply = "";
  for (const message of turn.messages) {
    const at =
      message.createdAt === undefined
        ? previous
        : Date.parse(message.createdAt);
    if (message.role === "assistant") {
      const { usage } = message;
      // pi marks an aborted generation as an error with its stop reason.
      const cancelled = message.stopReason === "cancelled";
      add(usage?.model ?? "assistant", previous, at, {
        "langfuse.observation.level": cancelled ? "ERROR" : undefined,
        "langfuse.observation.status_message": cancelled
          ? "stopReason: cancelled"
          : undefined,
        "langfuse.observation.metadata.stop_reason": message.stopReason,
        "langfuse.observation.type": "generation",
        "langfuse.observation.model.name": usage?.model,
        "langfuse.observation.usage_details": usage
          ? JSON.stringify({
              input: usage.inputTokens,
              output: usage.outputTokens,
              cache_read_input_tokens: usage.cacheReadInputTokens ?? 0,
              cache_creation_input_tokens: usage.cacheCreationInputTokens ?? 0,
            })
          : undefined,
        "langfuse.observation.output": serialize(message.content),
      });
      const text = message.content.flatMap((block) =>
        block.type === "text" ? [block.text] : [],
      );
      if (text.length > 0) reply = text.join("\n");
      for (const block of message.content) {
        if (block.type !== "tool_use") continue;
        const run = unseen.get(block.id);
        unseen.delete(block.id);
        const result = results.get(block.id);
        tool(
          {
            tool: block.name,
            input: block.input,
            output: run?.output ?? run?.error ?? result?.output,
            status: run?.status ?? result?.status,
          },
          run?.start ?? at,
          run?.end ?? at,
          false,
        );
      }
    }
    previous = at;
  }
  for (const run of unseen.values())
    tool(
      { ...run, output: run.output ?? run.error },
      run.start,
      run.end ?? turn.end,
      true,
    );

  spans.unshift({
    traceId,
    spanId: rootId,
    name: "Amp turn",
    kind: 1,
    startTimeUnixNano: nanos(turn.start),
    endTimeUnixNano: nanos(Math.max(turn.start, turn.end)),
    attributes: attributes({
      ...shared,
      "langfuse.observation.type": "agent",
      "langfuse.observation.input": clip(turn.prompt),
      "langfuse.observation.output": clip(reply),
      // pi marks the turn an error when it or any tool failed, and flags a
      // cancelled turn in metadata.
      "langfuse.observation.level":
        turn.status === "error" || failed ? "ERROR" : undefined,
      "langfuse.observation.metadata.amp_status": turn.status,
      "langfuse.observation.metadata.cancelled":
        turn.status === "cancelled" ? "true" : undefined,
      "langfuse.observation.metadata.amp_order": "00000",
    }),
  });
  return { spans, media };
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
  const order = (row: Observation): string =>
    show(row.metadata?.amp_order ?? "");
  const traces = new Map<string, Observation[]>();
  for (const row of observations)
    traces.set(row.traceId, [...(traces.get(row.traceId) ?? []), row]);
  const turns = [...traces.values()]
    .map((rows) => rows.sort((a, b) => order(a).localeCompare(order(b))))
    .sort((a, b) =>
      (a[0]?.startTime ?? "").localeCompare(b[0]?.startTime ?? ""),
    );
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
    const lines: string[] = [];
    for (const row of rows) {
      const output = parse(row.output);
      if (row.type === "AGENT") {
        lines.push(
          "",
          `## Turn ${last + 1} at ${row.startTime}`,
          "",
          `User: ${show(parse(row.input))}`,
        );
      } else if (row.type === "GENERATION" && Array.isArray(output)) {
        const blocks: readonly unknown[] = output;
        for (const block of blocks) {
          if (typeof block !== "object" || block === null) continue;
          if ("thinking" in block && block.thinking !== "")
            lines.push("", `Thinking: ${show(block.thinking)}`);
          else if ("text" in block)
            lines.push("", `Assistant: ${show(block.text)}`);
        }
      } else if (row.type === "TOOL") {
        const who =
          row.metadata?.amp_subagent === "true" ? "Subagent tool" : "Tool";
        const status = row.metadata?.amp_status;
        lines.push(
          "",
          `${who} ${row.name ?? ""}${status === undefined ? "" : ` (${show(status)})`}: ${show(parse(row.input))}`,
        );
        if (output !== undefined)
          lines.push(`Result: ${clip(show(output), resultLimit)}`);
      }
    }
    const turn = lines.join("\n");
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

// One Amp turn as the trace Factory keeps of it. A turn is one trace: an
// agent span for the prompt, a generation span per assistant message and a
// tool span per tool call, named the way Langfuse maps OpenTelemetry
// attributes. session.ts reads a thread back from those traces.

/** Tells Amp sessions apart from DSPy program traces in the same project. */
export const sessionTag = "amp-session";
/** The store rejects oversized requests; one huge tool output must not drop its turn. */
const fieldLimit = 100_000;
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
export function clip(text: string, limit = fieldLimit): string {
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

/** An image in a tool's output that the store can render. */
interface ImageBlock {
  readonly type: "image";
  readonly mimeType: string;
  /** The image's bytes, in base64. */
  readonly data: string;
}

function isImage(block: unknown): block is ImageBlock {
  if (!isRecord(block) || block.type !== "image") return false;
  return (
    typeof block.data === "string" &&
    typeof block.mimeType === "string" &&
    mediaTypes.has(block.mimeType)
  );
}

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
    if (!isImage(block)) return block;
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

type Attributes = Readonly<Record<string, Value | undefined>>;
type ToolResultBlock = Extract<Block, { readonly type: "tool_result" }>;

/** What every span of a turn's trace says about the turn. */
function traceAttributes(turn: Turn): Attributes {
  const { context = {} } = turn;
  const { turnNumber } = context;
  return {
    "langfuse.trace.name": "Amp session",
    "langfuse.trace.tags": [sessionTag],
    "langfuse.session.id": turn.threadID,
    "langfuse.user.id": turn.userID,
    "langfuse.release": turn.release,
    "langfuse.trace.metadata.amp_thread_id": turn.threadID,
    "langfuse.trace.metadata.amp_parent_thread_id":
      turn.parentThreadID ?? undefined,
    "langfuse.trace.metadata.plugin_version": turn.release,
    "langfuse.trace.metadata.cwd": context.cwd,
    "langfuse.trace.metadata.git_branch": context.gitBranch,
    "langfuse.trace.metadata.turn_number":
      turnNumber === undefined ? undefined : String(turnNumber),
  };
}

/** What a generation span says about an assistant message. */
function generationAttributes(message: Message): Attributes {
  const { usage } = message;
  // pi marks an aborted generation as an error with its stop reason.
  const cancelled = message.stopReason === "cancelled";
  return {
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
  };
}

/**
 * The same levels as Langfuse's pi extension: a failed tool is an error, and
 * one that never finished is a warning.
 */
function toolLevel(
  status: string | undefined,
): { level: string; message: string } | undefined {
  if (status === "error")
    return { level: "ERROR", message: "Tool execution failed" };
  if (status === "cancelled")
    return { level: "WARNING", message: "Tool run cancelled" };
  return undefined;
}

/** The tool results in the transcript, by the tool call each answers. */
function transcriptResults(
  messages: readonly Message[],
): ReadonlyMap<string, ToolResultBlock> {
  const results = messages
    .filter((message) => message.role === "user")
    .flatMap((message) => message.content)
    .flatMap((block) => (block.type === "tool_result" ? [block] : []));
  return new Map(results.map((block) => [block.toolUseID, block]));
}

/** When a span ran, in milliseconds. */
interface Interval {
  readonly start: number;
  readonly end: number;
}

/** A turn's trace while it is built: its spans in the order they were added. */
class TurnTrace {
  readonly #turn: Turn;
  readonly #source: SpanSource;
  readonly #traceId: string;
  readonly #rootId: string;
  readonly #shared: Attributes;
  readonly #results: ReadonlyMap<string, ToolResultBlock>;
  /** The tool calls no assistant message has claimed yet. */
  readonly #unseen: Map<string, ToolRun>;
  readonly #spans: Span[] = [];
  readonly #media: Media[] = [];
  #failed = false;
  #reply = "";

  constructor(turn: Turn, source: SpanSource) {
    this.#turn = turn;
    this.#source = source;
    this.#traceId = source.id(16);
    this.#rootId = source.id(8);
    this.#shared = traceAttributes(turn);
    this.#results = transcriptResults(turn.messages);
    this.#unseen = new Map(turn.tools);
  }

  #add(
    name: string,
    { start, end }: Interval,
    record: Attributes,
    spanId = this.#source.id(8),
  ): void {
    this.#spans.push({
      traceId: this.#traceId,
      spanId,
      parentSpanId: this.#rootId,
      name,
      kind: 1,
      startTimeUnixNano: nanos(start),
      endTimeUnixNano: nanos(Math.max(start, end)),
      attributes: attributes({
        ...this.#shared,
        ...record,
        "langfuse.observation.metadata.amp_order": String(
          this.#spans.length + 1,
        ).padStart(5, "0"),
      }),
    });
  }

  #tool(
    run: Pick<ToolRun, "tool" | "input" | "output" | "status">,
    time: Interval,
    subagent: boolean,
  ): void {
    const { status } = run;
    const spanId = this.#source.id(8);
    const extracted = extractMedia(
      run.output,
      this.#traceId,
      spanId,
      this.#source,
    );
    this.#media.push(...extracted.media);
    if (status === "error") this.#failed = true;
    const level = toolLevel(status);
    this.#add(
      run.tool,
      time,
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
  }

  /** A tool call of the transcript, with what the plugin saw of its run. */
  #called(
    block: Extract<Block, { readonly type: "tool_use" }>,
    at: number,
  ): void {
    const run = this.#unseen.get(block.id);
    this.#unseen.delete(block.id);
    const result = this.#results.get(block.id);
    this.#tool(
      {
        tool: block.name,
        input: block.input,
        output: run?.output ?? run?.error ?? result?.output,
        status: run?.status ?? result?.status,
      },
      { start: run?.start ?? at, end: run?.end ?? at },
      false,
    );
  }

  /** An assistant message: its generation span, then its tool calls. */
  assistant(message: Message, time: Interval): void {
    this.#add(
      message.usage?.model ?? "assistant",
      time,
      generationAttributes(message),
    );
    const text = message.content.flatMap((block) =>
      block.type === "text" ? [block.text] : [],
    );
    if (text.length > 0) this.#reply = text.join("\n");
    for (const block of message.content)
      if (block.type === "tool_use") this.#called(block, time.end);
  }

  /**
   * The finished trace. Tool calls no message claimed came from a Task
   * subagent, and the turn's own span goes first.
   */
  finish(): { spans: Span[]; media: Media[] } {
    const turn = this.#turn;
    for (const run of this.#unseen.values())
      this.#tool(
        { ...run, output: run.output ?? run.error },
        { start: run.start, end: run.end ?? turn.end },
        true,
      );
    this.#spans.unshift({
      traceId: this.#traceId,
      spanId: this.#rootId,
      name: "Amp turn",
      kind: 1,
      startTimeUnixNano: nanos(turn.start),
      endTimeUnixNano: nanos(Math.max(turn.start, turn.end)),
      attributes: attributes({
        ...this.#shared,
        "langfuse.observation.type": "agent",
        "langfuse.observation.input": clip(turn.prompt),
        "langfuse.observation.output": clip(this.#reply),
        // pi marks the turn an error when it or any tool failed, and flags a
        // cancelled turn in metadata.
        "langfuse.observation.level":
          turn.status === "error" || this.#failed ? "ERROR" : undefined,
        "langfuse.observation.metadata.amp_status": turn.status,
        "langfuse.observation.metadata.cancelled":
          turn.status === "cancelled" ? "true" : undefined,
        "langfuse.observation.metadata.amp_order": "00000",
      }),
    });
    return { spans: this.#spans, media: this.#media };
  }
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
  const trace = new TurnTrace(turn, source);
  let previous = turn.start;
  for (const message of turn.messages) {
    const at =
      message.createdAt === undefined
        ? previous
        : Date.parse(message.createdAt);
    if (message.role === "assistant")
      trace.assistant(message, { start: previous, end: at });
    previous = at;
  }
  return trace.finish();
}

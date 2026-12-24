// Amp memory: each Amp turn goes to the Langfuse factory project as one trace
// (#189). A thread's first turn recalls past threads whose prompts share its
// telling words, and search_amp_sessions and read_amp_session find and read
// past threads. A workspace secret proxy swaps the project key into the
// authorization header of requests to Langfuse, so every project's orbs send
// to the factory project, the plugin sends only the proxy's placeholder, and
// the key never enters the orb. Without that secret, the plugin does nothing.
import { createHash, randomBytes } from "node:crypto";
import type {
  PluginAPI,
  PluginThread,
  ThreadMessage,
  ThreadMessageID,
  ThreadToolResultBlock,
  ToolResultEvent,
} from "@ampcode/plugin";
import { version } from "../../package.json" with { type: "json" };

const host = "us.cloud.langfuse.com";
const api = `https://${host}/api/public`;
/** Tells Amp sessions apart from DSPy program traces in the same project. */
export const sessionTag = "amp-session";
/** Langfuse rejects oversized requests; one huge tool output must not drop its turn. */
const fieldLimit = 100_000;
/** How much of each tool result read_amp_session returns. */
const resultLimit = 4000;
/**
 * How much of a thread one read_amp_session call returns, in whole turns.
 * Amp's code mode cuts tool results at 256 KiB, and a page this size also
 * fits an agent's context.
 */
const pageLimit = 100_000;
/** Image types Langfuse media renders in a trace. */
const mediaTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

type Headers = Readonly<Record<string, string>>;

/** An image cut out of a tool result, uploaded as Langfuse media. */
interface Media {
  readonly traceId: string;
  readonly observationId: string;
  readonly contentType: string;
  readonly bytes: Buffer;
  readonly sha256Hash: string;
}

/** Where and how far into its thread a turn ran, for finding it later. */
interface TurnContext {
  readonly cwd?: string;
  readonly gitBranch?: string;
  readonly turnNumber?: number;
}

interface ToolRun {
  readonly tool: string;
  readonly input: unknown;
  readonly start: number;
  end?: number;
  status?: string;
  output?: unknown;
  error?: string;
}

interface Turn {
  readonly start: number;
  readonly tools: Map<string, ToolRun>;
}

interface Span {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: 1;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly attributes: readonly Attribute[];
}

type Value = string | readonly string[];

interface Attribute {
  readonly key: string;
  readonly value:
    | { readonly stringValue: string }
    | {
        readonly arrayValue: {
          readonly values: readonly { readonly stringValue: string }[];
        };
      };
}

interface Observation {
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

/** A past thread whose turns matched a search. */
interface Match {
  readonly threadID: string;
  readonly startTime: string;
  readonly prompt: string;
  readonly reply: string;
  readonly terms: readonly string[];
}

const hex = (bytes: number): string => randomBytes(bytes).toString("hex");
const nanos = (ms: number): string => `${BigInt(Math.round(ms)) * 1_000_000n}`;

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

function attributes(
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
  const match = /^T-([0-9a-f]{8})-([0-9a-f]{4})-7/iu.exec(threadID);
  return match ? Number.parseInt(`${match[1]}${match[2]}`, 16) : undefined;
}

interface TurnInput {
  readonly threadID: string;
  readonly parentThreadID: string | null;
  readonly userID: string | undefined;
  readonly prompt: string;
  readonly status: string;
  readonly start: number;
  readonly end: number;
  readonly messages: readonly ThreadMessage[];
  readonly tools: ReadonlyMap<string, ToolRun>;
  readonly context?: TurnContext;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Swaps each base64 image block in a tool output for a Langfuse media
 * reference, so the image renders in the trace instead of filling the field
 * with base64. Returns the output unchanged when it holds no such image.
 */
function extractMedia(
  output: unknown,
  traceId: string,
  observationId: string,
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
    const bytes = Buffer.from(block.data, "base64");
    const sha256Hash = createHash("sha256").update(bytes).digest("base64");
    media.push({
      traceId,
      observationId,
      contentType: block.mimeType,
      bytes,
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
 * in tool results come back as media to upload alongside the spans.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns ThreadMessage, whose nested members are mutable.
export function turnSpans(turn: Readonly<TurnInput>): {
  spans: Span[];
  media: Media[];
} {
  const traceId = hex(16);
  const rootId = hex(8);
  const turnNumber = turn.context?.turnNumber;
  const shared = {
    "langfuse.trace.name": "Amp session",
    "langfuse.trace.tags": [sessionTag],
    "langfuse.session.id": turn.threadID,
    "langfuse.user.id": turn.userID,
    "langfuse.release": version,
    "langfuse.trace.metadata.amp_thread_id": turn.threadID,
    "langfuse.trace.metadata.amp_parent_thread_id":
      turn.parentThreadID ?? undefined,
    "langfuse.trace.metadata.plugin_version": version,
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
    spanId = hex(8),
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
    name: string,
    input: unknown,
    output: unknown,
    status: string | undefined,
    start: number,
    end: number,
    subagent: boolean,
  ): void => {
    const spanId = hex(8);
    const extracted = extractMedia(output, traceId, spanId);
    media.push(...extracted.media);
    if (status === "error") failed = true;
    // The same levels as Langfuse's pi extension: a failed tool is an
    // error, and one that never finished is a warning.
    const level =
      status === "error"
        ? { level: "ERROR", message: "Tool execution failed" }
        : status === "cancelled"
          ? { level: "WARNING", message: "Tool run cancelled" }
          : undefined;
    add(
      name,
      start,
      end,
      {
        "langfuse.observation.type": "tool",
        "langfuse.observation.input": serialize(input),
        "langfuse.observation.output":
          output === undefined ? undefined : serialize(extracted.output),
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

  const results = new Map<string, ThreadToolResultBlock>();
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
          block.name,
          block.input,
          run?.output ?? run?.error ?? result?.output,
          run?.status ?? result?.status,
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
      run.tool,
      run.input,
      run.output ?? run.error,
      run.status,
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

function parse(text: string | null | undefined): unknown {
  if (text == null) return undefined;
  try {
    // Observation I/O is any JSON value or a plain string.
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function show(value: unknown): string {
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

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** The Bearer placeholder, or undefined when this orb has no Langfuse secret proxy. */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
async function proxied(amp: Readonly<PluginAPI>): Promise<string | undefined> {
  // Outside an orb no secret proxy swaps the placeholder for the key.
  if (process.env.AMP_ORB !== "1") return undefined;
  const listed = await amp.$`amp secrets proxy list --json`;
  if (listed.exitCode !== 0) return undefined;
  const secrets: unknown = JSON.parse(listed.stdout);
  const listedSecrets: readonly unknown[] = Array.isArray(secrets)
    ? secrets
    : [];
  const secret = listedSecrets.find(
    (item) =>
      isRecord(item) && item.domain === host && item.header === "authorization",
  );
  if (!isRecord(secret) || typeof secret.replacement !== "string")
    return undefined;
  return `Bearer ${secret.replacement}`;
}

/**
 * Waits up to 20 seconds for the orb to route Langfuse through the secret
 * proxy. Amp starts plugins a few seconds before it routes secret domains,
 * and a request sent before then reaches Langfuse with the placeholder and
 * leaves this process bypassing the proxy for about 40 seconds more. Past
 * the deadline the plugin tries anyway, so a failure shows its notice.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
async function routed(amp: Readonly<PluginAPI>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const listed = await amp.$`amp secrets proxy routing list --json`;
      const body: unknown =
        listed.exitCode === 0 ? JSON.parse(listed.stdout) : undefined;
      const domains: readonly unknown[] =
        isRecord(body) && Array.isArray(body.domains) ? body.domains : [];
      if (
        domains.some(
          (item) =>
            isRecord(item) && item.domain === host && item.routing === "routed",
        )
      )
        return;
    } catch {
      // An unreadable listing counts as not routed yet.
    }
    await sleep(500);
  }
}

/** The Langfuse headers for the project the key belongs to. */
async function connect(authorization: string): Promise<Headers> {
  // A project key lists only its own project; later requests name it.
  const response = await retrying(`${api}/projects`, {
    headers: { authorization },
  });
  if (!response.ok)
    throw new Error(
      `Langfuse rejected the project key (HTTP ${response.status}).`,
    );
  const body: unknown = await response.json();
  const projects: readonly unknown[] =
    isRecord(body) && Array.isArray(body.data) ? body.data : [];
  const project = projects[0];
  if (!isRecord(project) || typeof project.id !== "string")
    throw new Error("Langfuse listed no project for the key.");
  return { authorization, "langfuse-project-id": project.id };
}

async function read(
  headers: Headers,
  threadID: string,
): Promise<Observation[]> {
  const created = threadCreatedAt(threadID) ?? Date.now() - 90 * 86_400_000;
  const rows: Observation[] = [];
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({
      sessionId: threadID,
      fields: "core,basic,io,metadata",
      fromStartTime: new Date(created - 3_600_000).toISOString(),
      toStartTime: new Date(Date.now() + 3_600_000).toISOString(),
      limit: "1000",
      ...(cursor === undefined ? {} : { cursor }),
    });
    const response = await fetch(`${api}/v2/observations?${query}`, {
      headers,
    });
    if (!response.ok)
      throw new Error(
        `Langfuse returned HTTP ${response.status} reading ${threadID}.`,
      );
    // The Observations API v2 response schema, limited to the fields requested.
    const page = (await response.json()) as {
      readonly data: readonly Observation[];
      readonly meta?: { readonly cursor?: string | null };
    };
    rows.push(...page.data);
    cursor = page.meta?.cursor ?? undefined;
  } while (cursor !== undefined);
  return rows;
}

/** Words too common to tell one thread from another. */
const stopwords = new Set(
  "about after again also because been before being both build change code could does doing done each file files from have here into just like make more most much need only other over please same should some such than that their them then there these they thing this those through under until very want were what when where which while will with work would your".split(
    " ",
  ),
);

/**
 * The prompt's most telling words for a keyword search, at most three:
 * identifiers such as file names, issue URLs and camelCase names first,
 * then longer words.
 */
export function recallTerms(prompt: string): string[] {
  const seen = new Set<string>();
  const words = (
    prompt.match(/[\p{L}\p{N}](?:[\p{L}\p{N}._/-]*[\p{L}\p{N}])?/gu) ?? []
  ).filter((word) => {
    const key = word.toLowerCase();
    if (key.length < 4 || stopwords.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const specific = (word: string): number =>
    /[\d._/-]|\p{Ll}\p{Lu}/u.test(word) ? 1 : 0;
  return words
    .map((word, index) => ({ word, index }))
    .sort(
      (a, b) =>
        specific(b.word) - specific(a.word) ||
        b.word.length - a.word.length ||
        a.index - b.index,
    )
    .slice(0, 3)
    .map(({ word }) => word);
}

/**
 * The turns whose prompt (input) or final reply (output) holds the phrase.
 * Langfuse's `matches` operator is an indexed, case-insensitive literal
 * search; Langfuse limits the window to the plan's data access.
 */
async function searchTurns(
  headers: Headers,
  column: "input" | "output",
  phrase: string,
  signal?: AbortSignal,
): Promise<Observation[]> {
  const query = new URLSearchParams({
    fields: "core,basic,io",
    fromStartTime: new Date(Date.now() - 90 * 86_400_000).toISOString(),
    limit: "50",
    filter: JSON.stringify([
      {
        type: "boolean",
        column: "isRootObservation",
        operator: "=",
        value: true,
      },
      {
        type: "arrayOptions",
        column: "tags",
        operator: "any of",
        value: [sessionTag],
      },
      { type: "string", column, operator: "matches", value: phrase },
    ]),
  });
  const response = await retrying(`${api}/v2/observations?${query}`, {
    headers,
    signal,
  });
  if (!response.ok)
    throw new Error(`Langfuse returned HTTP ${response.status} searching.`);
  // The Observations API v2 response schema, limited to the fields requested.
  const page = (await response.json()) as {
    readonly data: readonly Observation[];
  };
  return [...page.data];
}

/**
 * One entry per thread, most matched terms first, then the newest. Each
 * shows the thread's newest matching turn. Leaves out the current thread.
 */
export function rankMatches(
  found: readonly {
    readonly term: string;
    readonly rows: readonly Observation[];
  }[],
  current: string,
): Match[] {
  const threads = new Map<
    string,
    { startTime: string; prompt: string; reply: string; terms: Set<string> }
  >();
  for (const { term, rows } of found)
    for (const row of rows) {
      const threadID = row.sessionId;
      if (threadID == null || threadID === current) continue;
      const turn = {
        startTime: row.startTime,
        prompt: show(parse(row.input)),
        reply: show(parse(row.output)),
      };
      const entry = threads.get(threadID);
      if (entry === undefined)
        threads.set(threadID, { ...turn, terms: new Set([term]) });
      else {
        entry.terms.add(term);
        if (turn.startTime > entry.startTime) Object.assign(entry, turn);
      }
    }
  return [...threads]
    .map(([threadID, entry]) => ({
      threadID,
      startTime: entry.startTime,
      prompt: entry.prompt,
      reply: entry.reply,
      terms: [...entry.terms],
    }))
    .sort(
      (a, b) =>
        b.terms.length - a.terms.length ||
        b.startTime.localeCompare(a.startTime),
    );
}

const excerpt = (text: string, limit = 240): string => {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  return line.length <= limit ? line : `${line.slice(0, limit)}…`;
};

/** One bullet per thread: its ID, date, matched terms, prompt and outcome. */
export function formatMatches(matches: readonly Match[]): string {
  return matches
    .map((match) =>
      [
        `- ${match.threadID} (${match.startTime.slice(0, 10)}; matched ${match.terms.map((term) => `"${term}"`).join(", ")}): ${excerpt(match.prompt)}`,
        ...(match.reply === "" ? [] : [`  Outcome: ${excerpt(match.reply)}`]),
      ].join("\n"),
    )
    .join("\n");
}

/** The hidden note on later turns, so the agent remembers memory exists. */
export const reminder =
  "Amp memory: search_amp_sessions finds past Amp threads by keyword, and read_amp_session reads one back. Check them when earlier work, decisions or findings could help with this request.";

/**
 * The first turn's hidden note: past threads whose prompts share the new
 * prompt's telling words, one search per word, at most five threads.
 */
async function recall(
  headers: Headers,
  prompt: string,
  current: string,
  signal: AbortSignal,
): Promise<string> {
  const terms = recallTerms(prompt);
  const found = await Promise.all(
    terms.map(async (term) => ({
      term,
      rows: await searchTurns(headers, "input", term, signal),
    })),
  );
  const matches = rankMatches(found, current).slice(0, 5);
  if (matches.length === 0) return reminder;
  return `Amp memory: past Amp threads whose prompts mention ${terms.map((term) => `"${term}"`).join(", ")}, best match first. If one looks relevant, read it with read_amp_session before redoing its work; otherwise ignore this. Search for more with search_amp_sessions.\n${formatMatches(matches)}`;
}

/**
 * Whether the prompt starting this turn is the thread's first message,
 * whether or not Amp has stored it yet.
 */
async function firstTurn(
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginThread, whose nested members are mutable.
  thread: PluginThread,
  prompt: ThreadMessageID,
): Promise<boolean> {
  try {
    const [first] = await thread.messages({
      full: true,
      from: "start",
      limit: 1,
    });
    return first === undefined || first.id === prompt;
  } catch {
    return false;
  }
}

/**
 * Runs work with a deadline: past it, aborts the work's requests and
 * rejects.
 */
async function within<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Langfuse didn't answer within ${ms / 1000} s.`));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches with the retries Langfuse's SDK uses: up to three more attempts
 * after a network error, a 429 or a 5xx, backing off from one second or
 * waiting as long as Retry-After asks. Other responses return at once.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- fetch takes a mutable RequestInit.
async function retrying(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let response: Response | undefined;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (attempt >= 3 || init.signal?.aborted === true) throw error;
    }
    if (
      response !== undefined &&
      (attempt >= 3 || (response.status !== 429 && response.status < 500))
    )
      return response;
    const after = Number(response?.headers.get("retry-after"));
    await sleep(after > 0 ? after * 1000 : 1000 * 2 ** attempt);
  }
}

async function send(headers: Headers, spans: readonly Span[]): Promise<void> {
  const response = await retrying(`${api}/otel/v1/traces`, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      // Without it Langfuse delays the trace on the v2 read path.
      "x-langfuse-ingestion-version": "4",
    },
    body: JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: attributes({ "service.name": "amp" }) },
          scopeSpans: [{ scope: { name: "@quantile-co/factory/amp" }, spans }],
        },
      ],
    }),
  });
  if (!response.ok)
    throw new Error(`Langfuse rejected a turn (HTTP ${response.status}).`);
}

/**
 * Uploads an image the way Langfuse's SDKs do: ask for a presigned URL,
 * PUT the bytes to blob storage, then report the upload's status. Langfuse
 * returns no URL for an image the project already holds.
 */
async function upload(headers: Headers, media: Readonly<Media>): Promise<void> {
  const json = { ...headers, "content-type": "application/json" };
  const created = await retrying(`${api}/media`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      traceId: media.traceId,
      observationId: media.observationId,
      contentType: media.contentType,
      contentLength: media.bytes.length,
      sha256Hash: media.sha256Hash,
      field: "output",
    }),
  });
  if (!created.ok)
    throw new Error(`Langfuse refused an image (HTTP ${created.status}).`);
  // The media upload URL response schema.
  const { mediaId, uploadUrl } = (await created.json()) as {
    readonly mediaId: string;
    readonly uploadUrl?: string | null;
  };
  if (uploadUrl == null) return;
  const start = Date.now();
  const put = await retrying(uploadUrl, {
    method: "PUT",
    headers: {
      "content-type": media.contentType,
      "x-amz-checksum-sha256": media.sha256Hash,
    },
    body: new Uint8Array(media.bytes),
  });
  await retrying(`${api}/media/${encodeURIComponent(mediaId)}`, {
    method: "PATCH",
    headers: json,
    body: JSON.stringify({
      uploadedAt: new Date().toISOString(),
      uploadHttpStatus: put.status,
      uploadHttpError: put.ok ? null : await put.text(),
      uploadTimeMs: Date.now() - start,
    }),
  });
  if (!put.ok) throw new Error(`An image upload failed (HTTP ${put.status}).`);
}

/**
 * The turn's number in its thread, counting the user's prompts. The first
 * turn a plugin process sees counts the whole transcript, so the number
 * survives a reload; later turns add one.
 */
/* oxlint-disable typescript/prefer-readonly-parameter-types -- Amp owns PluginThread, whose nested members are mutable, and counts is the plugin's own cache. */
async function countPrompts(
  thread: PluginThread,
  counts: Map<string, number>,
  threadID: string,
): Promise<number | undefined> {
  /* oxlint-enable typescript/prefer-readonly-parameter-types */
  const known = counts.get(threadID);
  if (known !== undefined) {
    counts.set(threadID, known + 1);
    return known + 1;
  }
  try {
    let count = 0;
    // Amp returns at most 20 messages a call; stop at 2,000.
    for (let offset = 0; offset < 2000; offset += 20) {
      const page = await thread.messages({
        full: true,
        from: "start",
        offset,
        limit: 20,
        roles: ["user"],
      });
      for (const message of page)
        if (message.content.some((block) => block.type === "text")) count++;
      if (page.length < 20) {
        counts.set(threadID, count);
        return count;
      }
    }
  } catch {
    // Without a count the turn still records.
  }
  return undefined;
}

/**
 * Registers the recorder and read_amp_session. Amp keeps one tool.result
 * handler per plugin, so the caller passes each tool.result to the returned
 * function from its own handler.
 */
/* oxlint-disable typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI and ToolResultEvent, whose nested members are mutable. */
export function memory(
  amp: PluginAPI,
): (event: Readonly<ToolResultEvent>) => void {
  /* oxlint-enable typescript/prefer-readonly-parameter-types */
  const authorizing = (async () => {
    try {
      return await proxied(amp);
    } catch (error) {
      amp.logger.log(`Amp memory: no Langfuse secret proxy: ${String(error)}`);
      return undefined;
    }
  })();
  // Connect on first use and again after a failure, so a Langfuse outage at
  // startup doesn't stop recording for the life of the plugin.
  // Start waiting for routing now, so it's usually done by the first turn.
  const routing = (async () => {
    if ((await authorizing) !== undefined) await routed(amp);
  })();
  let connected: Promise<Headers> | undefined;
  const headers = async (authorization: string): Promise<Headers> => {
    await routing;
    connected ??= connect(authorization);
    try {
      return await connected;
    } catch (error) {
      connected = undefined;
      throw error;
    }
  };
  // Broken recording or recall must not go unnoticed: show each one's first
  // failure at once, then at most every half hour while it lasts.
  const alert = (
    problem: string,
  ): { failed: (error: unknown) => Promise<void>; recovered: () => void } => {
    let alerted = 0;
    return {
      async failed(error) {
        const message = `Amp memory: ${problem} ${error instanceof Error ? error.message : String(error)}`;
        amp.logger.log(message);
        if (Date.now() - alerted < 30 * 60_000) return;
        alerted = Date.now();
        try {
          await amp.ui.notify(message);
        } catch {
          // The client may have no UI, such as amp -x; the log keeps it.
        }
      },
      recovered() {
        alerted = 0;
      },
    };
  };
  const recordAlert = alert(
    "turns aren't reaching Langfuse, so this thread isn't being recorded.",
  );
  const recallAlert = alert(
    "past threads couldn't be recalled from Langfuse for this thread's first turn.",
  );
  const workspaceRoot = amp.system.workspaceRoot;
  const cwd = workspaceRoot
    ? amp.helpers.filePathFromURI(workspaceRoot)
    : process.cwd();
  const prompts = new Map<string, number>();
  const turns = new Map<string, Turn>();
  const pending = new Set<Promise<void>>();
  const turn = (threadID: string): Turn => {
    let current = turns.get(threadID);
    if (!current) {
      current = { start: Date.now(), tools: new Map() };
      turns.set(threadID, current);
    }
    return current;
  };

  // A thread's first turn gets the past threads its prompt recalls, as a
  // hidden note after the prompt rather than in the system prompt, which
  // would break the prompt cache. Later turns get a one-line reminder.
  // Recall waits at most ten seconds, including a new orb's wait for secret
  // proxy routing, and never fails the turn: past that, or on an error, the
  // turn gets the reminder and the user a notice.
  amp.on("agent.start", async (event, ctx) => {
    turns.set(event.thread.id, { start: Date.now(), tools: new Map() });
    const authorization = await authorizing;
    if (authorization === undefined) return {};
    let note = reminder;
    if (await firstTurn(ctx.thread, event.id)) {
      try {
        note = await within(10_000, async (signal) =>
          recall(
            await headers(authorization),
            event.message,
            event.thread.id,
            signal,
          ),
        );
        recallAlert.recovered();
      } catch (error) {
        await recallAlert.failed(error);
      }
    }
    return { message: { content: note, display: false } };
  });
  amp.on("tool.call", (event) => {
    turn(event.thread.id).tools.set(event.toolUseID, {
      tool: event.tool,
      input: event.input,
      start: Date.now(),
    });
    return { action: "allow" };
  });
  amp.on("agent.end", (event, ctx) => {
    const current = turn(event.thread.id);
    turns.delete(event.thread.id);
    const end = Date.now();
    // Recording never delays or fails the agent's turn.
    const recording = (async (): Promise<void> => {
      const authorization = await authorizing;
      if (authorization === undefined) return;
      let parentThreadID: string | null = null;
      try {
        parentThreadID = await ctx.thread.parentThreadID();
      } catch {
        // Only the plugin's current thread reports its parent.
      }
      const turnNumber = await countPrompts(
        ctx.thread,
        prompts,
        event.thread.id,
      );
      let gitBranch: string | undefined;
      try {
        const branch = await amp.$`git -C ${cwd} rev-parse --abbrev-ref HEAD`;
        if (branch.exitCode === 0) gitBranch = branch.stdout.trim();
      } catch {
        // Outside a Git checkout the turn records without a branch.
      }
      const { spans, media } = turnSpans({
        threadID: event.thread.id,
        parentThreadID,
        userID: amp.system.user?.id,
        prompt: event.message,
        status: event.status,
        start: current.start,
        end,
        messages: event.messages,
        tools: current.tools,
        context: { cwd, gitBranch, turnNumber },
      });
      try {
        const project = await headers(authorization);
        await send(project, spans);
        // An image that fails to upload shows as a broken reference; the
        // rest of the turn is already stored.
        for (const item of media) await upload(project, item);
        recordAlert.recovered();
      } catch (error) {
        await recordAlert.failed(error);
      }
    })();
    pending.add(recording);
    void (async () => {
      await recording;
      pending.delete(recording);
    })();
  });
  amp.onDispose(async () => {
    await Promise.all(pending);
  });

  void (async () => {
    const authorization = await authorizing;
    if (authorization === undefined) return;
    amp.registerTool({
      name: "read_amp_session",
      title: "Read Amp session",
      description:
        "Read a past Amp thread back from the Langfuse factory project, Factory's memory store of Amp sessions: each turn's user prompt, assistant replies and thinking, and tool calls with their results (shortened). Use it to recall what an earlier thread did, decided or found. Pass the thread ID, such as T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d. A long thread comes back in pages of about 100 KB of whole turns; the page ends by naming the fromTurn that reads the next one.",
      inputSchema: {
        type: "object",
        properties: {
          threadID: {
            type: "string",
            description: "The Amp thread ID, T- followed by a UUID.",
          },
          fromTurn: {
            type: "integer",
            minimum: 1,
            description:
              "The first turn to return, counting from 1. Defaults to 1.",
          },
        },
        required: ["threadID"],
      },
      async execute(input) {
        const threadID =
          typeof input.threadID === "string" ? input.threadID.trim() : "";
        if (!/^T-[0-9a-f-]{36}$/iu.test(threadID))
          throw new Error("Pass threadID as T- followed by a UUID.");
        const fromTurn = input.fromTurn ?? 1;
        if (
          typeof fromTurn !== "number" ||
          !Number.isInteger(fromTurn) ||
          fromTurn < 1
        )
          throw new Error("Pass fromTurn as a whole number from 1.");
        return formatSession(
          threadID,
          await read(await headers(authorization), threadID),
          fromTurn,
        );
      },
    });
    amp.registerTool({
      name: "search_amp_sessions",
      title: "Search Amp sessions",
      description:
        "Find past Amp threads in the Langfuse factory project, Factory's memory store of Amp sessions, whose user prompts or final replies contain a word or exact phrase (case-insensitive, literal, not semantic). Returns up to 10 threads with each one's newest matching prompt and outcome, threads matching more terms first. Pass a few specific terms, such as a file name, error message, issue number or tool name, then read a promising thread with read_amp_session.",
      inputSchema: {
        type: "object",
        properties: {
          terms: {
            type: "array",
            items: { type: "string" },
            description:
              "Up to 3 words or exact phrases, each searched on its own.",
          },
        },
        required: ["terms"],
      },
      async execute(input, ctx) {
        const terms = (Array.isArray(input.terms) ? input.terms : [])
          .filter((term): term is string => typeof term === "string")
          .map((term) => term.trim())
          .filter((term) => /[\p{L}\p{N}]/u.test(term))
          .slice(0, 3);
        if (terms.length === 0)
          throw new Error("Pass terms as 1 to 3 words or phrases.");
        const project = await headers(authorization);
        const found = await Promise.all(
          terms.map(async (term) => {
            const [prompts, replies] = await Promise.all([
              searchTurns(project, "input", term, ctx.signal),
              searchTurns(project, "output", term, ctx.signal),
            ]);
            return { term, rows: [...prompts, ...replies] };
          }),
        );
        const matches = rankMatches(found, ctx.thread.id).slice(0, 10);
        return matches.length === 0
          ? `No past Amp session's prompt or final reply contains ${terms.map((term) => `"${term}"`).join(" or ")}.`
          : formatMatches(matches);
      },
    });
  })();

  return (event) => {
    const run = turns.get(event.thread.id)?.tools.get(event.toolUseID);
    const record: ToolRun = run ?? {
      tool: event.tool,
      input: event.input,
      start: Date.now(),
    };
    record.end = Date.now();
    record.status = event.status;
    record.output = event.output;
    record.error = event.error;
    turn(event.thread.id).tools.set(event.toolUseID, record);
  };
}

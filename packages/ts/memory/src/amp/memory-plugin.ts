// Amp memory: each Amp turn goes to the Langfuse factory project as one trace
// (#189). A thread's first turn recalls past threads whose prompts share its
// telling words, and search_amp_sessions and read_amp_session find and read
// past threads. A workspace secret proxy swaps the project key into the
// authorization header of requests to Langfuse, so every project's orbs send
// to the factory project, the plugin sends only the proxy's placeholder, and
// the key never enters the orb. Without that secret, the plugin does nothing.
import type {
  AgentEndEvent,
  AgentStartEvent,
  AgentStartResult,
  PluginAPI,
  PluginThread,
  ThreadMessageID,
  ToolResultEvent,
} from "@ampcode/plugin";
import { proxied, routed } from "../adapters/amp-secret-proxy.ts";
import { LangfuseTraceStore } from "../adapters/langfuse-trace-store.ts";
import { NodeSpanSource } from "../adapters/node-span-source.ts";
import { recall } from "../services/recall.ts";
import {
  begin,
  end,
  type OpenTurn,
  type OpenTurns,
  record,
  toolCalled,
  toolEnded,
} from "../services/record.ts";
import type { TraceStore } from "../services/trace-store.ts";
import { reminder } from "../types/turn.ts";
import { readTool, searchTool } from "./session-tools.ts";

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
        if (message.content.some((block) => block.type === "text")) count += 1;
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

/** A failure the user should hear about, and its end. */
interface Alert {
  readonly failed: (error: unknown) => Promise<void>;
  readonly recovered: () => void;
}

/**
 * Broken recording or recall must not go unnoticed: shows a problem's first
 * failure at once, then at most every half hour while it lasts.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
function alert(amp: Pick<PluginAPI, "logger" | "ui">, problem: string): Alert {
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
}

/**
 * The store, or undefined when this orb has no Langfuse secret proxy. It
 * starts waiting for routing at once, so that's usually done by the first
 * turn.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
async function connect(amp: PluginAPI): Promise<TraceStore | undefined> {
  // Outside an orb no secret proxy swaps the placeholder for the key.
  if (process.env.AMP_ORB !== "1") return undefined;
  let authorization: string | undefined;
  try {
    authorization = await proxied(amp);
  } catch (error) {
    amp.logger.log(`Amp memory: no Langfuse secret proxy: ${String(error)}`);
  }
  return authorization === undefined
    ? undefined
    : new LangfuseTraceStore({ authorization, ready: routed(amp) });
}

/** The thread's parent; only the plugin's current thread reports one. */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginThread, whose nested members are mutable.
async function parentOf(thread: PluginThread): Promise<string | null> {
  try {
    return await thread.parentThreadID();
  } catch {
    return null;
  }
}

/** The checkout's branch; outside a Git checkout the turn records without one. */
async function branchOf(
  amp: Pick<PluginAPI, "$">,
  cwd: string,
): Promise<string | undefined> {
  try {
    const branch = await amp.$`git -C ${cwd} rev-parse --abbrev-ref HEAD`;
    return branch.exitCode === 0 ? branch.stdout.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** What the plugin keeps for as long as it runs. */
interface Memory {
  readonly amp: PluginAPI;
  /** The plugin's version, which each trace carries. */
  readonly release: string;
  readonly store: Promise<TraceStore | undefined>;
  readonly cwd: string;
  /** How many prompts each thread has had. */
  readonly prompts: Map<string, number>;
  readonly turns: OpenTurns;
  readonly recordAlert: Alert;
  readonly recallAlert: Alert;
}

/* oxlint-disable typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, PluginThread and its events, whose nested members are mutable, and Memory holds the plugin's own caches. */

/**
 * The hidden note a turn starts with. A thread's first turn gets the past
 * threads its prompt recalls, as a note after the prompt rather than in the
 * system prompt, which would break the prompt cache. Later turns get a
 * one-line reminder. Recall waits at most ten seconds, including a new orb's
 * wait for secret proxy routing, and never fails the turn: past that, or on
 * an error, the turn gets the reminder and the user a notice.
 */
async function startTurn(
  memory: Memory,
  event: AgentStartEvent,
  thread: PluginThread,
): Promise<AgentStartResult> {
  begin(memory.turns, event.thread.id, Date.now());
  const store = await memory.store;
  if (store === undefined) return {};
  let note = reminder;
  if (await firstTurn(thread, event.id)) {
    try {
      note = await within(10_000, async (signal) =>
        recall(store, event.message, event.thread.id, signal),
      );
      memory.recallAlert.recovered();
    } catch (error) {
      await memory.recallAlert.failed(error);
    }
  }
  return { message: { content: note, display: false } };
}

/** Stores a finished turn as one trace. A failure tells the user and never throws. */
async function recordTurn(
  memory: Memory,
  event: AgentEndEvent,
  thread: PluginThread,
  turn: OpenTurn & { readonly end: number },
): Promise<void> {
  const { amp, cwd } = memory;
  const store = await memory.store;
  if (store === undefined) return;
  const parentThreadID = await parentOf(thread);
  const turnNumber = await countPrompts(
    thread,
    memory.prompts,
    event.thread.id,
  );
  const gitBranch = await branchOf(amp, cwd);
  try {
    await record(
      { store, source: new NodeSpanSource() },
      {
        threadID: event.thread.id,
        parentThreadID,
        userID: amp.system.user?.id,
        release: memory.release,
        prompt: event.message,
        status: event.status,
        start: turn.start,
        end: turn.end,
        messages: event.messages,
        tools: turn.tools,
        context: { cwd, gitBranch, turnNumber },
      },
    );
    memory.recordAlert.recovered();
  } catch (error) {
    await memory.recordAlert.failed(error);
  }
}

/** Registers the two tools once the store is known, and none without one. */
async function registerTools(memory: Memory): Promise<void> {
  const store = await memory.store;
  if (store === undefined) return;
  memory.amp.registerTool(readTool(store));
  memory.amp.registerTool(searchTool(store));
}

/**
 * Registers the recorder and the two tools. `release` is the plugin's
 * version, which each trace carries. Amp keeps only the last handler a
 * plugin registers for an event, and Check squared answers tool.result too,
 * so the plugin's entry file registers one tool.result handler and passes
 * each event to the function this returns.
 */
export function memoryPlugin(
  amp: PluginAPI,
  release: string,
): (event: ToolResultEvent) => void {
  const { workspaceRoot } = amp.system;
  const memory: Memory = {
    amp,
    release,
    store: connect(amp),
    cwd: workspaceRoot
      ? amp.helpers.filePathFromURI(workspaceRoot)
      : process.cwd(),
    prompts: new Map(),
    turns: new Map(),
    recordAlert: alert(
      amp,
      "turns aren't reaching Langfuse, so this thread isn't being recorded.",
    ),
    recallAlert: alert(
      amp,
      "past threads couldn't be recalled from Langfuse for this thread's first turn.",
    ),
  };
  const { turns } = memory;
  const pending = new Set<Promise<void>>();

  amp.on("agent.start", async (event, ctx) =>
    startTurn(memory, event, ctx.thread),
  );
  amp.on("tool.call", (event) => {
    toolCalled(
      turns,
      {
        threadID: event.thread.id,
        toolUseID: event.toolUseID,
        tool: event.tool,
        input: event.input,
      },
      Date.now(),
    );
    return { action: "allow" };
  });
  amp.on("agent.end", (event, ctx) => {
    const finished = Date.now();
    const turn = end(turns, event.thread.id, finished);
    // Recording never delays or fails the agent's turn.
    const recording = recordTurn(memory, event, ctx.thread, {
      ...turn,
      end: finished,
    });
    pending.add(recording);
    void (async () => {
      await recording;
      pending.delete(recording);
    })();
  });
  amp.onDispose(async () => {
    await Promise.all(pending);
  });
  void registerTools(memory);

  return (event) => {
    toolEnded(
      turns,
      {
        threadID: event.thread.id,
        toolUseID: event.toolUseID,
        tool: event.tool,
        input: event.input,
        status: event.status,
        output: event.output,
        error: event.error,
      },
      Date.now(),
    );
  };
}
/* oxlint-enable typescript/prefer-readonly-parameter-types */

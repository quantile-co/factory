// Amp memory: each Amp turn goes to the Langfuse factory project as one trace
// (#189). A thread's first turn recalls past threads whose prompts share its
// telling words, and search_amp_sessions and read_amp_session find and read
// past threads. A workspace secret proxy swaps the project key into the
// authorization header of requests to Langfuse, so every project's orbs send
// to the factory project, the plugin sends only the proxy's placeholder, and
// the key never enters the orb. Without that secret, the plugin does nothing.
import type {
  PluginAPI,
  PluginThread,
  ThreadMessageID,
  ToolResultEvent,
} from "@ampcode/plugin";
import {
  LangfuseTraceStore,
  langfuseHost,
} from "../adapters/langfuse-trace-store.ts";
import { NodeSpanSource } from "../adapters/node-span-source.ts";
import { read, recall, search } from "../services/recall.ts";
import {
  begin,
  end,
  type OpenTurns,
  record,
  toolCalled,
  toolEnded,
} from "../services/record.ts";
import { reminder } from "../types/turn.ts";

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
      isRecord(item) &&
      item.domain === langfuseHost &&
      item.header === "authorization",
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
            isRecord(item) &&
            item.domain === langfuseHost &&
            item.routing === "routed",
        )
      )
        return;
    } catch {
      // An unreadable listing counts as not routed yet.
    }
    await sleep(500);
  }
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

/**
 * Registers the recorder and the two tools. `release` is the plugin's
 * version, which each trace carries. Amp keeps only the last handler a
 * plugin registers for an event, and Check squared answers tool.result too,
 * so the plugin's entry file registers one tool.result handler and passes
 * each event to the function this returns.
 */
/* oxlint-disable typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI and ToolResultEvent, whose nested members are mutable. */
export function memoryPlugin(
  amp: PluginAPI,
  release: string,
): (event: ToolResultEvent) => void {
  /* oxlint-enable typescript/prefer-readonly-parameter-types */
  const source = new NodeSpanSource();
  // The store, or undefined when this orb has no Langfuse secret proxy. It
  // starts waiting for routing now, so that's usually done by the first turn.
  const connecting = (async (): Promise<LangfuseTraceStore | undefined> => {
    let authorization: string | undefined;
    try {
      authorization = await proxied(amp);
    } catch (error) {
      amp.logger.log(`Amp memory: no Langfuse secret proxy: ${String(error)}`);
    }
    return authorization === undefined
      ? undefined
      : new LangfuseTraceStore({ authorization, ready: routed(amp) });
  })();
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
  const { workspaceRoot } = amp.system;
  const cwd = workspaceRoot
    ? amp.helpers.filePathFromURI(workspaceRoot)
    : process.cwd();
  const prompts = new Map<string, number>();
  const turns: OpenTurns = new Map();
  const pending = new Set<Promise<void>>();

  // A thread's first turn gets the past threads its prompt recalls, as a
  // hidden note after the prompt rather than in the system prompt, which
  // would break the prompt cache. Later turns get a one-line reminder.
  // Recall waits at most ten seconds, including a new orb's wait for secret
  // proxy routing, and never fails the turn: past that, or on an error, the
  // turn gets the reminder and the user a notice.
  amp.on("agent.start", async (event, ctx) => {
    begin(turns, event.thread.id, Date.now());
    const store = await connecting;
    if (store === undefined) return {};
    let note = reminder;
    if (await firstTurn(ctx.thread, event.id)) {
      try {
        note = await within(10_000, async (signal) =>
          recall(store, event.message, event.thread.id, signal),
        );
        recallAlert.recovered();
      } catch (error) {
        await recallAlert.failed(error);
      }
    }
    return { message: { content: note, display: false } };
  });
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
    const recording = (async (): Promise<void> => {
      const store = await connecting;
      if (store === undefined) return;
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
      try {
        await record(
          { store, source },
          {
            threadID: event.thread.id,
            parentThreadID,
            userID: amp.system.user?.id,
            release,
            prompt: event.message,
            status: event.status,
            start: turn.start,
            end: finished,
            messages: event.messages,
            tools: turn.tools,
            context: { cwd, gitBranch, turnNumber },
          },
        );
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
    const store = await connecting;
    if (store === undefined) return;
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
        return read(store, threadID, fromTurn);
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
        return search(store, terms, ctx.thread.id, ctx.signal);
      },
    });
  })();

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

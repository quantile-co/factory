import type { PluginAPI, ToolResultEvent } from "@ampcode/plugin";
import { afterEach, expect, it, vi } from "vitest";
import { reminder } from "../types/turn.ts";
import { memoryPlugin } from "./memory-plugin.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const thread = "T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d";

type Handler = (...args: readonly unknown[]) => unknown;

/** A fake Amp host for memoryPlugin: its handlers, tools and the notices it shows. */
function fakeAmp(routedAfter = 0): {
  notices: string[];
  tools: string[];
  handlers: Map<string, Handler>;
  disposed: () => Promise<void>;
  toolResult: (event: Readonly<ToolResultEvent>) => void;
  firstTurn: (threadID: string) => Promise<unknown>;
} {
  const routedAt = Date.now() + routedAfter;
  const notices: string[] = [];
  const tools: string[] = [];
  const handlers = new Map<string, Handler>();
  let dispose: (() => Promise<void>) | undefined;
  const amp = {
    on(event: string, handler: Handler) {
      handlers.set(event, handler);
    },
    onDispose(handler: () => Promise<void>) {
      dispose = handler;
    },
    registerTool(tool: { readonly name: string }) {
      tools.push(tool.name);
    },
    logger: { log() {} },
    ui: {
      async notify(message: string) {
        notices.push(message);
      },
    },
    system: { user: { id: "user" } },
    helpers: {},
    async $(command: readonly string[]) {
      const text = command.join("");
      if (text.startsWith("git ")) return { exitCode: 0, stdout: "main\n" };
      const routing = Date.now() >= routedAt ? "routed" : "not routed";
      return {
        exitCode: 0,
        stdout: JSON.stringify(
          text.includes("routing list")
            ? {
                enabled: true,
                domains: [{ domain: "us.cloud.langfuse.com", routing }],
              }
            : [
                {
                  domain: "us.cloud.langfuse.com",
                  header: "authorization",
                  replacement: "placeholder",
                },
              ],
        ),
      };
    },
  };
  // The fake holds only the parts of Amp's plugin API the plugin calls.
  const toolResult = memoryPlugin(amp as unknown as PluginAPI, "1.2.3");
  const firstTurn = async (threadID: string): Promise<unknown> =>
    handlers.get("agent.start")?.(
      { id: 1, thread: { id: threadID }, message: "Fix packages/web/retry.ts" },
      { thread: { id: threadID, messages: async () => [{ id: 1 }] } },
    );
  return {
    notices,
    tools,
    handlers,
    disposed: async () => dispose?.(),
    toolResult,
    firstTurn,
  };
}

it("sends nothing to Langfuse until the orb routes it through the secret proxy, within recall's ten seconds", async () => {
  // A real clock: the notice throttle treats times near 0 as just alerted.
  vi.useFakeTimers({ now: Date.parse("2026-12-23T05:45:29Z") });
  vi.stubEnv("AMP_ORB", "1");
  // A request before routing would carry the placeholder straight to Langfuse.
  const sent: number[] = [];
  vi.stubGlobal("fetch", async (url: string): Promise<Response> => {
    sent.push(Date.now());
    return Response.json(
      url.endsWith("/projects") ? { data: [{ id: "project" }] } : { data: [] },
    );
  });
  // Routing comes up 6 s into the first turn, as it can on a new orb.
  const { notices, firstTurn } = fakeAmp(6000);

  const routedAt = Date.now() + 6000;
  const first = firstTurn(thread);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await first).toEqual({
    message: { content: reminder, display: false },
  });
  expect(sent.length).toBeGreaterThan(0);
  expect(Math.min(...sent)).toBeGreaterThanOrEqual(routedAt);
  expect(notices).toEqual([]);
});

it("gives first-turn recall ten seconds, then falls back to the reminder and tells the user once", async () => {
  vi.useFakeTimers();
  vi.stubEnv("AMP_ORB", "1");
  // Langfuse accepts the key but never answers a search.
  vi.stubGlobal(
    "fetch",
    async (url: string, init: Readonly<RequestInit>): Promise<Response> => {
      if (url.endsWith("/projects"))
        return Response.json({ data: [{ id: "project" }] });
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
    },
  );
  const { notices, firstTurn } = fakeAmp();
  let settled = false;
  const first = (async (): Promise<unknown> => {
    const result = await firstTurn(thread);
    settled = true;
    return result;
  })();
  await vi.advanceTimersByTimeAsync(9900);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(await first).toEqual({
    message: { content: reminder, display: false },
  });
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("couldn't be recalled");

  // A second thread that also times out doesn't repeat the notice.
  const second = firstTurn("T-00000000-0000-7000-8000-000000000004");
  await vi.advanceTimersByTimeAsync(10_000);
  await second;
  expect(notices).toHaveLength(1);
});

it("records a turn with the tool results the entry file passes it, and its release", async () => {
  vi.stubEnv("AMP_ORB", "1");
  const traces: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init: Readonly<RequestInit>): Promise<Response> => {
      if (url.endsWith("/otel/v1/traces") && typeof init.body === "string")
        traces.push(init.body);
      return Response.json(
        url.endsWith("/projects")
          ? { data: [{ id: "project" }] }
          : { data: [] },
      );
    },
  );
  const { handlers, toolResult, disposed, tools } = fakeAmp();
  const context = {
    thread: {
      id: thread,
      messages: async () => [],
      parentThreadID: async () => null,
    },
  };

  await handlers.get("agent.start")?.(
    { id: 1, thread: { id: thread }, message: "Read a.ts" },
    context,
  );
  const call: Omit<ToolResultEvent, "status"> = {
    thread: { id: thread },
    toolUseID: "toolu_1",
    tool: "Read",
    input: { path: "a.ts" },
  };
  expect(handlers.get("tool.call")?.(call)).toEqual({ action: "allow" });
  toolResult({ ...call, status: "done", output: "file body" });
  handlers.get("agent.end")?.(
    {
      id: 1,
      thread: { id: thread },
      message: "Read a.ts",
      status: "done",
      messages: [],
    },
    context,
  );
  // Disposing waits for the recording the turn's end started.
  await disposed();

  expect([...tools].sort()).toEqual([
    "read_amp_session",
    "search_amp_sessions",
  ]);
  expect(traces).toHaveLength(1);
  const body = traces[0] ?? "";
  expect(body).toContain('"name":"Read"');
  expect(body).toContain("file body");
  expect(body).toContain(
    '{"key":"langfuse.release","value":{"stringValue":"1.2.3"}}',
  );
  expect(body).toContain(
    '{"key":"langfuse.trace.metadata.git_branch","value":{"stringValue":"main"}}',
  );
});

it("does nothing outside an orb: no note, no tools and no request", async () => {
  vi.stubEnv("AMP_ORB", "");
  const fetched = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetched);
  const { firstTurn, handlers, disposed, tools } = fakeAmp();

  expect(await firstTurn(thread)).toEqual({});
  handlers.get("agent.end")?.(
    {
      id: 1,
      thread: { id: thread },
      message: "Hello",
      status: "done",
      messages: [],
    },
    { thread: { id: thread } },
  );
  await disposed();

  expect(tools).toEqual([]);
  expect(fetched).not.toHaveBeenCalled();
});

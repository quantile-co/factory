import { expect, it } from "vitest";
import { FakeTraceStore } from "../adapters/fakes/fake-trace-store.ts";
import type { SpanSource, Turn } from "../types/turn.ts";
import {
  begin,
  end,
  type OpenTurns,
  record,
  toolCalled,
  toolEnded,
} from "./record.ts";

const thread = "T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d";

/** IDs that count up, and a hash that names what it hashed. */
function countingSource(): SpanSource {
  let next = 0;
  return {
    id: (bytes) => {
      next += 1;
      return String(next).padStart(bytes * 2, "0");
    },
    sha256: (base64) => `hash-of-${base64}`,
  };
}

const call = {
  threadID: thread,
  toolUseID: "toolu_1",
  tool: "Read",
  input: { path: "a.ts" },
};

it("keeps a tool call's start and input when its result arrives", () => {
  const turns: OpenTurns = new Map();
  begin(turns, thread, 1000);
  toolCalled(turns, call, 1100);
  toolEnded(
    turns,
    { ...call, input: { path: "changed" }, status: "done", output: "body" },
    1300,
  );

  const turn = end(turns, thread, 2000);
  expect(turn.start).toBe(1000);
  expect([...turn.tools]).toEqual([
    [
      "toolu_1",
      {
        tool: "Read",
        input: { path: "a.ts" },
        start: 1100,
        end: 1300,
        status: "done",
        output: "body",
        error: undefined,
      },
    ],
  ]);
  // The turn is over: the thread's next event starts a new one.
  expect(turns.has(thread)).toBe(false);
});

it("records a result whose call went unseen as starting and ending at once", () => {
  const turns: OpenTurns = new Map();
  // No agent.start either, as after a plugin reload in the middle of a turn.
  toolEnded(turns, { ...call, status: "error", error: "exit 1" }, 5000);

  const turn = end(turns, thread, 6000);
  expect(turn.start).toBe(5000);
  expect(turn.tools.get("toolu_1")).toMatchObject({
    start: 5000,
    end: 5000,
    status: "error",
    error: "exit 1",
  });
});

it("drops the tools of a turn that never ended when the next prompt starts", () => {
  const turns: OpenTurns = new Map();
  begin(turns, thread, 1000);
  toolCalled(turns, call, 1100);
  begin(turns, thread, 3000);

  const turn = end(turns, thread, 4000);
  expect(turn.start).toBe(3000);
  expect(turn.tools.size).toBe(0);
});

it("keeps each thread's turn apart", () => {
  const turns: OpenTurns = new Map();
  const other = "T-00000000-0000-7000-8000-000000000002";
  begin(turns, thread, 1000);
  begin(turns, other, 2000);
  toolCalled(turns, { ...call, threadID: other }, 2100);

  expect(end(turns, thread, 3000).tools.size).toBe(0);
  expect(end(turns, other, 3000).tools.size).toBe(1);
});

const finished = (tools: Turn["tools"]): Turn => ({
  threadID: thread,
  parentThreadID: null,
  userID: "user-1",
  release: "1.2.3",
  prompt: "Show the page",
  status: "done",
  start: 1000,
  end: 5000,
  messages: [],
  tools,
});

it("stores a turn's spans, then each image its tools returned", async () => {
  const store = new FakeTraceStore();
  await record(
    { store, source: countingSource() },
    finished(
      new Map([
        [
          "shot",
          {
            tool: "screenshot",
            input: {},
            start: 2000,
            end: 2100,
            status: "done",
            output: [{ type: "image", mimeType: "image/png", data: "cG5n" }],
          },
        ],
      ]),
    ),
  );

  expect(store.sent).toHaveLength(1);
  expect(store.sent[0]?.map((span) => span.name)).toEqual([
    "Amp turn",
    "screenshot",
  ]);
  const tool = store.sent[0]?.[1];
  expect(store.uploaded).toEqual([
    {
      traceId: tool?.traceId,
      observationId: tool?.spanId,
      contentType: "image/png",
      data: "cG5n",
      sha256Hash: "hash-of-cG5n",
    },
  ]);
});

it("uploads no image when the turn itself could not be stored", async () => {
  const store = new FakeTraceStore();
  store.failure = new Error("Langfuse rejected a turn (HTTP 503).");

  await expect(
    record({ store, source: countingSource() }, finished(new Map())),
  ).rejects.toThrow("HTTP 503");
  expect(store.uploaded).toEqual([]);
});

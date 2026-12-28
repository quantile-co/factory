import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { NodeSpanSource } from "../adapters/node-span-source.ts";
import { formatSession } from "./session.ts";
import { sessionTag, type Turn, threadCreatedAt, turnSpans } from "./turn.ts";

const release = "1.2.3";
const spansOf = (turn: Omit<Turn, "release">): ReturnType<typeof turnSpans> =>
  turnSpans({ ...turn, release }, new NodeSpanSource());

const thread = "T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d";

// Langfuse's documented OTel mapping, reduced to the fields read back.
function asObservations({ spans }: ReturnType<typeof turnSpans>) {
  return spans.map((span) => {
    const values = (key: string): string[] => {
      const value = span.attributes.find((a) => a.key === key)?.value;
      if (value === undefined) return [];
      return "stringValue" in value
        ? [value.stringValue]
        : value.arrayValue.values.map((v) => v.stringValue);
    };
    const str = (key: string): string | undefined => values(key)[0];
    const metadata: Record<string, string> = {};
    for (const { key } of span.attributes)
      if (key.startsWith("langfuse.observation.metadata."))
        metadata[key.slice(30)] = values(key)[0] ?? "";
      else if (key.startsWith("langfuse.trace.metadata."))
        metadata[key.slice(24)] = values(key)[0] ?? "";
    return {
      traceId: span.traceId,
      // Langfuse returns start times at millisecond precision.
      startTime: new Date(
        Number(BigInt(span.startTimeUnixNano) / 1_000_000n),
      ).toISOString(),
      type: (str("langfuse.observation.type") ?? "").toUpperCase(),
      name: span.name,
      input: str("langfuse.observation.input"),
      output: str("langfuse.observation.output"),
      level: str("langfuse.observation.level"),
      statusMessage: str("langfuse.observation.status_message"),
      metadata,
      sessionId: str("langfuse.session.id"),
      tags: values("langfuse.trace.tags"),
    };
  });
}

it("reads a turn back in transcript order, with subagent tools and the parent link", () => {
  const spans = spansOf({
    threadID: thread,
    parentThreadID: "T-019b0000-0000-7000-8000-000000000000",
    userID: "user-1",
    prompt: "Fix the login bug",
    status: "done",
    start: 1000,
    end: 9000,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "Fix the login bug" }],
      },
      {
        role: "assistant",
        createdAt: new Date(2000).toISOString(),
        usage: {
          model: "claude",
          inputTokens: 10,
          outputTokens: 5,
          cacheCreationInputTokens: null,
          cacheReadInputTokens: 3,
        },
        content: [
          { type: "thinking", thinking: "Check the session code." },
          {
            type: "tool_use",
            id: "local",
            name: "Read",
            input: { path: "a.ts" },
          },
          {
            type: "tool_use",
            id: "server",
            name: "Task",
            input: { prompt: "search" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            toolUseID: "local",
            status: "done",
            output: "transcript copy",
          },
          {
            type: "tool_result",
            toolUseID: "server",
            status: "done",
            output: "found it",
          },
        ],
      },
      {
        role: "assistant",
        createdAt: new Date(8000).toISOString(),
        content: [{ type: "text", text: "Fixed." }],
      },
    ],
    tools: new Map([
      [
        "local",
        {
          tool: "Read",
          input: { path: "a.ts" },
          start: 2100,
          end: 2200,
          status: "done",
          output: "file body",
        },
      ],
      // A Task subagent's tool fires under the parent thread but is not in its transcript.
      [
        "sub",
        {
          tool: "shell_command",
          input: { command: "rg login" },
          start: 3000,
          end: 3100,
          status: "error",
          error: "exit 1",
        },
      ],
    ]),
  });

  const rows = asObservations(spans);
  expect(new Set(rows.map((row) => row.traceId)).size).toBe(1);
  for (const row of rows) {
    expect(row.sessionId).toBe(thread);
    expect(row.tags).toEqual([sessionTag]);
  }

  // Langfuse returns rows unordered.
  expect(formatSession(thread, rows.reverse())).toBe(
    `# Amp thread ${thread} (child of T-019b0000-0000-7000-8000-000000000000)

## Turn 1 at 1970-01-01T00:00:01.000Z

User: Fix the login bug

Thinking: Check the session code.

Tool Read (done): {"path":"a.ts"}
Result: file body

Tool Task (done): {"prompt":"search"}
Result: found it

Assistant: Fixed.

Subagent tool shell_command (error): {"command":"rg login"}
Result: exit 1`,
  );
});

it("pages a long thread in whole turns of at most 100 KB, naming the next fromTurn", () => {
  // Replies of 30k, 60k and 50k characters: the first two fit a page, the third doesn't.
  const rows = [30_000, 60_000, 50_000].flatMap((size, index) =>
    asObservations(
      spansOf({
        threadID: thread,
        parentThreadID: null,
        userID: undefined,
        prompt: `Prompt ${index + 1}`,
        status: "done",
        start: 1000 * (index + 1),
        end: 1000 * (index + 1) + 500,
        messages: [
          {
            role: "assistant",
            createdAt: new Date(1000 * (index + 1) + 100).toISOString(),
            content: [{ type: "text", text: `${index + 1}`.repeat(size) }],
          },
        ],
        tools: new Map(),
      }),
    ),
  );

  const first = formatSession(thread, rows);
  expect(first).toContain("## Turn 2 at");
  expect(first).toContain("2".repeat(60_000));
  expect(first).not.toContain("User: Prompt 3");
  expect(first).toMatch(
    /\n\nShowing turns 1 to 2 of 3\. Call read_amp_session again with fromTurn 3 for the rest\.$/u,
  );

  const second = formatSession(thread, rows, 3);
  expect(second).toContain(`# Amp thread ${thread}\n\n## Turn 3 at`);
  expect(second).toContain("3".repeat(50_000));
  expect(second).not.toContain("User: Prompt 2");
  expect(second).not.toContain("Showing turns");

  expect(formatSession(thread, rows, 4)).toBe(
    `# Amp thread ${thread}\n\nThe thread has 3 turns; there is no turn 4.`,
  );
});

it("clips a single turn bigger than a page instead of returning nothing", () => {
  const rows = asObservations(
    spansOf({
      threadID: thread,
      parentThreadID: null,
      userID: undefined,
      prompt: "Dump everything",
      status: "done",
      start: 1000,
      end: 2000,
      messages: [
        {
          role: "assistant",
          createdAt: new Date(1500).toISOString(),
          content: [{ type: "text", text: "x".repeat(99_000) }],
        },
        {
          role: "assistant",
          createdAt: new Date(1600).toISOString(),
          content: [{ type: "text", text: "y".repeat(99_000) }],
        },
      ],
      tools: new Map(),
    }),
  );
  const page = formatSession(thread, rows);
  expect(page).toContain("User: Dump everything");
  expect(page.length).toBeLessThan(101_000);
  expect(page).toMatch(/… \[\d+ more characters\]$/u);
});

it("uploads tool images as media and marks failed and cancelled work like pi", () => {
  // Its SHA-256 has + and / in the first 22 base64 characters.
  const png = Buffer.from("png-0");
  const turn = spansOf({
    threadID: thread,
    parentThreadID: null,
    userID: undefined,
    prompt: "Show the page",
    status: "cancelled",
    start: 1000,
    end: 5000,
    messages: [
      {
        role: "assistant",
        createdAt: new Date(2000).toISOString(),
        content: [
          { type: "tool_use", id: "shot", name: "screenshot", input: {} },
        ],
      },
      {
        role: "assistant",
        createdAt: new Date(4000).toISOString(),
        stopReason: "cancelled",
        content: [{ type: "text", text: "Stopping." }],
      },
    ],
    tools: new Map([
      [
        "shot",
        {
          tool: "screenshot",
          input: {},
          start: 2100,
          end: 2200,
          status: "done",
          output: [
            { type: "text", text: "Captured." },
            {
              type: "image",
              mimeType: "image/png",
              data: png.toString("base64"),
            },
          ],
        },
      ],
      [
        "sub",
        { tool: "Bash", input: {}, start: 3000, end: 3100, status: "error" },
      ],
      ["stuck", { tool: "Read", input: {}, start: 3200, status: "cancelled" }],
    ]),
    context: { cwd: "/repo", gitBranch: "main", turnNumber: 3 },
  });

  // Langfuse names media by the first 22 URL-safe characters of the hash.
  const hash = createHash("sha256").update(png).digest("base64");
  expect(turn.media).toHaveLength(1);
  const [media] = turn.media;
  expect(media?.sha256Hash).toBe(hash);
  expect(media?.data).toBe(png.toString("base64"));
  expect(media?.contentType).toBe("image/png");

  const rows = asObservations(turn);
  const shot = rows.find((row) => row.name === "screenshot");
  expect(media?.observationId).toBe(
    turn.spans[rows.findIndex((row) => row === shot)]?.spanId,
  );
  const id = "h53Ky4UaFh-tTrplU_fq25";
  expect(JSON.parse(shot?.output ?? "")).toEqual([
    { type: "text", text: "Captured." },
    {
      type: "image",
      mimeType: "image/png",
      data: `@@@langfuseMedia:type=image/png|id=${id}|source=base64_data_uri@@@`,
    },
  ]);

  const byName = (name: string) => rows.find((row) => row.name === name);
  expect(byName("Bash")).toMatchObject({
    level: "ERROR",
    statusMessage: "Tool execution failed",
  });
  expect(byName("Read")).toMatchObject({
    level: "WARNING",
    statusMessage: "Tool run cancelled",
  });
  expect(byName("screenshot")?.level).toBeUndefined();
  expect(
    rows
      .filter((row) => row.name === "assistant")
      .map((row) => [row.level, row.statusMessage]),
  ).toEqual([
    [undefined, undefined],
    ["ERROR", "stopReason: cancelled"],
  ]);
  // A failed tool makes the turn an error even though the user cancelled it.
  expect(byName("Amp turn")).toMatchObject({
    level: "ERROR",
    metadata: expect.objectContaining({
      cancelled: "true",
      cwd: "/repo",
      git_branch: "main",
      turn_number: "3",
      plugin_version: release,
    }),
  });
});

it("bounds a read by the thread's creation time", () => {
  expect(threadCreatedAt("T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d")).toBe(
    0x019b2c3d4e5f,
  );
  expect(threadCreatedAt("T-not-a-uuid")).toBeUndefined();
});

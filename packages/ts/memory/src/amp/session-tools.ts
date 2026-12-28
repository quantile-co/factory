// The two tools the memory plugin gives the agent: one finds past threads by
// keyword, the other reads one back.
import type { PluginToolDefinition } from "@ampcode/plugin";
import { read, search } from "../services/recall.ts";
import type { TraceStore } from "../services/trace-store.ts";

/** read_amp_session: a past thread as text, one page of whole turns. */
export function readTool(store: TraceStore): PluginToolDefinition {
  return {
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
  };
}

/** search_amp_sessions: the past threads whose turns hold a word or phrase. */
export function searchTool(store: TraceStore): PluginToolDefinition {
  return {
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
  };
}

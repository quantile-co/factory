// Recalling past threads: the note a thread's first turn gets, the search
// tool's answer, and a thread read back as text.
import {
  formatMatches,
  quoted,
  rankMatches,
  recallTerms,
} from "../types/recall.ts";
import { formatSession } from "../types/session.ts";
import { reminder } from "../types/turn.ts";
import type { TraceStore } from "./trace-store.ts";

/**
 * The first turn's hidden note: past threads whose prompts share the new
 * prompt's telling words, one search per word, at most five threads.
 */
export async function recall(
  store: TraceStore,
  prompt: string,
  current: string,
  signal?: AbortSignal,
): Promise<string> {
  const terms = recallTerms(prompt);
  const found = await Promise.all(
    terms.map(async (term) => ({
      term,
      rows: await store.search("input", term, signal),
    })),
  );
  const matches = rankMatches(found, current).slice(0, 5);
  if (matches.length === 0) return reminder;
  return `Amp memory: past Amp threads whose prompts mention ${quoted(terms)}, best match first. If one looks relevant, read it with read_amp_session before redoing its work; otherwise ignore this. Search for more with search_amp_sessions.\n${formatMatches(matches)}`;
}

/**
 * Up to ten past threads whose prompts or final replies hold one of the
 * terms, threads matching more terms first; the current thread is left out.
 */
export async function search(
  store: TraceStore,
  terms: readonly string[],
  current: string,
  signal?: AbortSignal,
): Promise<string> {
  const found = await Promise.all(
    terms.map(async (term) => {
      const [prompts, replies] = await Promise.all([
        store.search("input", term, signal),
        store.search("output", term, signal),
      ]);
      return { term, rows: [...prompts, ...replies] };
    }),
  );
  const matches = rankMatches(found, current).slice(0, 10);
  return matches.length === 0
    ? `No past Amp session's prompt or final reply contains ${quoted(terms, " or ")}.`
    : formatMatches(matches);
}

/** A past thread as text, one page of whole turns from `fromTurn` on. */
export async function read(
  store: TraceStore,
  threadID: string,
  fromTurn = 1,
): Promise<string> {
  return formatSession(threadID, await store.read(threadID), fromTurn);
}

// Finding past threads by the words of a prompt: which words to search for,
// how the turns found rank as threads, and how a thread is listed.
import { type Observation, parse, show } from "./session.ts";

/** A past thread whose turns matched a search. */
export interface Match {
  readonly threadID: string;
  readonly startTime: string;
  readonly prompt: string;
  readonly reply: string;
  readonly terms: readonly string[];
}

/** The turns one search term found. */
export interface Found {
  readonly term: string;
  readonly rows: readonly Observation[];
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
 * One entry per thread, most matched terms first, then the newest. Each
 * shows the thread's newest matching turn. Leaves out the current thread.
 */
export function rankMatches(found: readonly Found[], current: string): Match[] {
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

/** Search terms as a quoted list, joined by `separator`. */
export function quoted(terms: readonly string[], separator = ", "): string {
  return terms.map((term) => `"${term}"`).join(separator);
}

/** One bullet per thread: its ID, date, matched terms, prompt and outcome. */
export function formatMatches(matches: readonly Match[]): string {
  return matches
    .map((match) =>
      [
        `- ${match.threadID} (${match.startTime.slice(0, 10)}; matched ${quoted(match.terms)}): ${excerpt(match.prompt)}`,
        ...(match.reply === "" ? [] : [`  Outcome: ${excerpt(match.reply)}`]),
      ].join("\n"),
    )
    .join("\n");
}

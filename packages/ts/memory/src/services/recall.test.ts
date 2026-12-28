import { expect, it } from "vitest";
import { FakeTraceStore } from "../adapters/fakes/fake-trace-store.ts";
import type { Observation } from "../types/session.ts";
import { reminder } from "../types/turn.ts";
import { read, recall, search } from "./recall.ts";

const current = "T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d";
const retry = "T-00000000-0000-7000-8000-000000000001";
const checkout = "T-00000000-0000-7000-8000-000000000002";

/** A turn's root span, as a search returns it. */
const turn = (
  sessionId: string,
  startTime: string,
  input: string,
  output: string,
): Observation => ({
  traceId: `${sessionId}-${startTime}`,
  type: "AGENT",
  name: "Amp turn",
  startTime,
  sessionId,
  input,
  output,
});

function stored(): FakeTraceStore {
  const store = new FakeTraceStore();
  store.rows = [
    turn(
      retry,
      "2026-11-01T00:00:00.000Z",
      "Fix packages/web/retry.ts",
      "The loop now stops after three tries.",
    ),
    turn(
      checkout,
      "2026-12-01T00:00:00.000Z",
      "Speed up checkout",
      "Cached the cart; retry.ts needed no change.",
    ),
    turn(
      current,
      "2026-12-20T00:00:00.000Z",
      "Look at retry.ts again",
      "Looking.",
    ),
  ];
  return store;
}

it("recalls past threads by the prompt's telling words, searching prompts only", async () => {
  const store = stored();
  const note = await recall(store, "Why does retry.ts loop?", current);

  expect(store.searches.every((asked) => asked.startsWith("input:"))).toBe(
    true,
  );
  expect(store.searches).toContain("input:retry.ts");
  // Only the thread whose prompt names the file, and never this thread.
  expect(note).toContain(retry);
  expect(note).not.toContain(checkout);
  expect(note).not.toContain(current);
  expect(note).toMatch(/^Amp memory: past Amp threads whose prompts mention /u);
});

it("falls back to the reminder when no past prompt matches", async () => {
  expect(await recall(stored(), "Rename the billing page", current)).toBe(
    reminder,
  );
  // A prompt with no telling word asks nothing.
  const store = stored();
  expect(await recall(store, "Do it now", current)).toBe(reminder);
  expect(store.searches).toEqual([]);
});

it("searches prompts and final replies, leaving out the current thread", async () => {
  const found = await search(stored(), ["retry.ts"], current);

  // The checkout thread matches by its reply alone.
  expect(found).toContain(retry);
  expect(found).toContain(checkout);
  expect(found).not.toContain(current);
});

it("ranks a thread matching more terms first and says when none match", async () => {
  const found = await search(stored(), ["retry.ts", "checkout"], current);
  expect(found.indexOf(checkout)).toBeLessThan(found.indexOf(retry));

  expect(await search(stored(), ["billing", "invoice"], current)).toBe(
    'No past Amp session\'s prompt or final reply contains "billing" or "invoice".',
  );
});

it("fails when the store does, so the caller can tell the user", async () => {
  const store = stored();
  store.failure = new Error("Langfuse returned HTTP 500 searching.");
  await expect(recall(store, "Fix retry.ts", current)).rejects.toThrow(
    "HTTP 500",
  );
});

it("reads one thread back as text, from the turn asked for", async () => {
  const store = stored();
  store.rows = [
    ...store.rows,
    turn(retry, "2026-11-02T00:00:00.000Z", "Add a test", "Added."),
  ];

  const whole = await read(store, retry);
  expect(whole).toContain(`# Amp thread ${retry}`);
  expect(whole).toContain("User: Fix packages/web/retry.ts");
  expect(whole).toContain("## Turn 2 at 2026-11-02T00:00:00.000Z");
  expect(whole).not.toContain("Speed up checkout");

  const second = await read(store, retry, 2);
  expect(second).toContain("User: Add a test");
  expect(second).not.toContain("User: Fix packages/web/retry.ts");
});

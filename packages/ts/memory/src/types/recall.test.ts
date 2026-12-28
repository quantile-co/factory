import { expect, it } from "vitest";
import { formatMatches, rankMatches, recallTerms } from "./recall.ts";

const thread = "T-019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d";

it("recalls by a prompt's identifiers before its longest plain words", () => {
  expect(
    recallTerms(
      "Please make the checkout internationalization work again: see packages/web/retry.ts and fixRetryLoop",
    ),
  ).toEqual(["packages/web/retry.ts", "fixRetryLoop", "internationalization"]);
  expect(recallTerms("Do it now")).toEqual([]);
});

it("ranks threads by how many terms they matched, then by their newest turn", () => {
  const row = (sessionId: string, startTime: string, input: string) => ({
    traceId: `${sessionId}-${startTime}`,
    type: "AGENT",
    startTime,
    sessionId,
    input,
    output: "Done.",
  });
  const old = "T-00000000-0000-7000-8000-000000000001";
  const recent = "T-00000000-0000-7000-8000-000000000002";
  const both = "T-00000000-0000-7000-8000-000000000003";
  const matches = rankMatches(
    [
      {
        term: "checkout",
        rows: [
          row(old, "2026-11-01T00:00:00.000Z", "Fix checkout"),
          row(recent, "2026-12-01T00:00:00.000Z", "Speed up checkout"),
          row(both, "2026-10-01T00:00:00.000Z", "Old checkout turn"),
          row(thread, "2026-12-20T00:00:00.000Z", "This thread"),
        ],
      },
      {
        term: "retry.ts",
        rows: [row(both, "2026-10-02T00:00:00.000Z", "Rewrite retry.ts")],
      },
    ],
    thread,
  );
  expect(matches.map((match) => match.threadID)).toEqual([both, recent, old]);
  // A thread shows its newest matching turn and every term it matched.
  expect(formatMatches(matches.slice(0, 1))).toBe(
    `- ${both} (2026-10-02; matched "checkout", "retry.ts"): Rewrite retry.ts
  Outcome: Done.`,
  );
});

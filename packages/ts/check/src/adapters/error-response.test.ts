import { GitHubError } from "@quantile-co/factory-github/adapters/github-client.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { expect, test } from "vitest";
import { errorReply, json, plain } from "./error-response.ts";

test.each([
  ["invalid", 400],
  ["unauthorized", 401],
  ["forbidden", 403],
  ["not-found", 404],
  ["failed", 422],
] as const)("answers a %s error with %i and its message", (kind, status) => {
  const logged: string[] = [];
  expect(
    errorReply(new AppError(kind, "why"), (message) => logged.push(message)),
  ).toEqual({ status, message: "why" });
  expect(logged).toEqual([]);
});

test("logs a GitHub failure and answers without its step or status", () => {
  const logged: string[] = [];
  expect(
    errorReply(new GitHubError("/repos/quantile-co/factory", 503), (message) =>
      logged.push(message),
    ),
  ).toEqual({ status: 502, message: "GitHub request failed" });
  expect(logged).toEqual([
    "GitHub /repos/quantile-co/factory request failed with 503",
  ]);
});

test("rethrows an error no service expected", () => {
  const bug = new TypeError("undefined is not a function");
  expect(() => errorReply(bug, () => undefined)).toThrow(bug);
});

test("responses are never cached", async () => {
  const text = plain(202, "Ignored");
  expect(text.status).toBe(202);
  expect(text.headers.get("cache-control")).toBe("no-store");
  expect(await text.text()).toBe("Ignored\n");
  const body = json(422, { error: "no" });
  expect(body.status).toBe(422);
  expect(body.headers.get("cache-control")).toBe("no-store");
  expect(await body.json()).toEqual({ error: "no" });
});

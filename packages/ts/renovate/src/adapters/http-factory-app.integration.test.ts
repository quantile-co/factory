import { afterEach, expect, it, vi } from "vitest";
import { HttpFactoryApp } from "./http-factory-app.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function app(waited: number[]): HttpFactoryApp {
  return new HttpFactoryApp({
    token: async (audience) => `token for ${audience}`,
    wait: async (milliseconds) => {
      waited.push(milliseconds);
    },
  });
}

it("tries again, waiting twice as long each time, until the app answers", async () => {
  const answers = [
    async () => Promise.reject(new Error("connection reset")),
    async () => new Response("busy", { status: 503 }),
    async () => new Response("{}"),
  ];
  const fetched = vi.fn(async () => (answers.shift() ?? answers[0])?.());
  vi.stubGlobal("fetch", fetched);
  const waited: number[] = [];
  await app(waited).mark(["a".repeat(40)]);
  expect(waited).toEqual([1000, 2000]);
  expect(fetched).toHaveBeenLastCalledWith(
    "https://factory-seven-gray.vercel.app/api/renovate",
    {
      method: "POST",
      headers: {
        authorization: "Bearer token for quantile-factory",
        "content-type": "application/json",
      },
      body: JSON.stringify({ commits: ["a".repeat(40)] }),
    },
  );
});

it("gives up after four tries with the app's status and answer", async () => {
  const fetched = vi.fn(
    async () => new Response("not a batch", { status: 409 }),
  );
  vi.stubGlobal("fetch", fetched);
  const waited: number[] = [];
  await expect(app(waited).merge("b".repeat(40))).rejects.toThrow(
    "The factory app's renovate/merge failed (HTTP 409): not a batch",
  );
  expect(fetched).toHaveBeenCalledTimes(4);
  expect(waited).toEqual([1000, 2000, 4000]);
});

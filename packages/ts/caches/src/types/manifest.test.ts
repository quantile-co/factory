import { expect, it } from "vitest";
import {
  manifestMessage,
  parseManifest,
  parseReport,
  turboMessage,
} from "./manifest.ts";

const row = "sha512-AA==\ta@1.0.0";
const task = "a".repeat(16);
const digest = "b".repeat(64);

it("reads a report's pnpm rows and Turbo entries", () => {
  expect(
    parseReport(
      JSON.stringify({ pnpm: { [row]: digest }, turbo: { [task]: digest } }),
    ),
  ).toEqual({ pnpm: { [row]: digest }, turbo: { [task]: digest } });
  expect(parseReport("{}")).toEqual({ pnpm: {}, turbo: {} });
});

it("rejects a report with a malformed key or hash", () => {
  const report = (pnpm: object, turbo: object): unknown =>
    parseReport(JSON.stringify({ pnpm, turbo }));
  // A key that walks out of the cache, and a hash that is not a SHA-256.
  expect(() => report({ "../x": digest }, {})).toThrow("Invalid");
  expect(() => report({}, { "../x": digest })).toThrow("Invalid");
  expect(() => report({ [row]: "b".repeat(63) }, {})).toThrow("Invalid");
  expect(() => report({}, { [task]: 1 })).toThrow("Invalid");
  expect(() => report([], {})).toThrow("Expected an object");
});

it("reads a manifest's sections and rejects one without them", () => {
  expect(
    parseManifest(
      JSON.stringify({
        pnpm: { [row]: digest },
        sections: { check: { turbo: { [task]: digest } }, test: {} },
      }),
    ),
  ).toEqual({
    pnpm: { [row]: digest },
    sections: { check: { turbo: { [task]: digest } }, test: { turbo: {} } },
  });
  expect(() => parseManifest(JSON.stringify({ pnpm: {} }))).toThrow(
    "Expected sections",
  );
});

it("names the repository, the team and the hash in what Sign signs", () => {
  expect(manifestMessage("quantile-co/factory", digest)).toBe(
    `quantile_factory_cache_1;quantile-co/factory;sha256:${digest}`,
  );
  expect(turboMessage("main", task, digest)).toBe(
    `quantile_factory_turbo_1;main;${task};sha256:${digest}`,
  );
});

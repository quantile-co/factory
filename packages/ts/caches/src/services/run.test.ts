import { FakeRunner } from "@quantile-co/factory-runner/adapters/fakes/fake-runner.ts";
import { expect, it } from "vitest";
import { FakeCache } from "../adapters/fakes/fake-cache.ts";
import type { Report } from "../types/manifest.ts";
import { run } from "./run.ts";

const row = "sha512-AA==\ta@1.0.0";
const task = "a".repeat(16);

function caches(): FakeCache[] {
  return [
    new FakeCache({
      name: "Nix",
      env: { NIX_CONFIG: "substituters =" },
      used: { report: {}, message: "2 unsigned Nix paths" },
    }),
    new FakeCache({
      name: "pnpm",
      used: {
        report: { pnpm: { [row]: "1".repeat(64) } },
        message: "1 pnpm index rows",
      },
    }),
    new FakeCache({
      name: "Turbo",
      env: { TURBO_TEAM: "main" },
      used: {
        report: { turbo: { [task]: "2".repeat(64) } },
        message: "1 Turbo entries",
      },
    }),
  ];
}

it("on a branch runs the command inside the caches' hooks and leaves nothing", async () => {
  const runner = new FakeRunner();
  const all = caches();
  const log: string[] = [];
  const result = await run(
    { runner, caches: all, log: (message) => log.push(message) },
    async (env) => {
      expect(all.map((cache) => cache.events)).toEqual([
        ["setup"],
        ["setup"],
        ["setup"],
      ]);
      return `${env.NIX_CONFIG};${env.TURBO_TEAM}`;
    },
  );
  expect(result).toBe("substituters =;main");
  // No cache is asked what it used, so nothing is collected for Sign.
  expect(all.map((cache) => cache.events)).toEqual([
    ["setup", "teardown"],
    ["setup", "teardown"],
    ["setup", "teardown"],
  ]);
  expect(runner.outputs).toEqual({});
  expect(log).toEqual([]);
});

it("on main reports what every cache used and passes Sign the unsigned file's SHA-256", async () => {
  const runner = new FakeRunner();
  const all = caches();
  const log: string[] = [];
  const left: Report[] = [];
  const result = await run(
    {
      runner,
      caches: all,
      leave: (report) => {
        left.push(report);
        return "f".repeat(64);
      },
      log: (message) => log.push(message),
    },
    async () => "done",
  );
  expect(result).toBe("done");
  // A cache reports after its hook is torn down, so its proxy has stopped.
  expect(all.map((cache) => cache.events)).toEqual([
    ["setup", "teardown", "report"],
    ["setup", "teardown", "report"],
    ["setup", "teardown", "report"],
  ]);
  expect(left).toEqual([
    { pnpm: { [row]: "1".repeat(64) }, turbo: { [task]: "2".repeat(64) } },
  ]);
  expect(runner.outputs).toEqual({ unsigned: "f".repeat(64) });
  expect(log).toEqual([
    `Left 2 unsigned Nix paths, 1 pnpm index rows and 1 Turbo entries for the Sign job (sha256 ${"f".repeat(64)}).`,
  ]);
});

it("reports empty pnpm and Turbo parts when no cache has any", async () => {
  const left: Report[] = [];
  await run(
    {
      runner: new FakeRunner(),
      caches: [],
      leave: (report) => {
        left.push(report);
        return "0".repeat(64);
      },
      log: () => undefined,
    },
    async () => undefined,
  );
  expect(left).toEqual([{ pnpm: {}, turbo: {} }]);
});

it("leaves nothing for Sign when the command fails", async () => {
  const runner = new FakeRunner();
  const all = caches();
  let left = false;
  await expect(
    run(
      {
        runner,
        caches: all,
        leave: () => {
          left = true;
          return "f".repeat(64);
        },
        log: () => undefined,
      },
      async () => {
        throw new Error("Check failed");
      },
    ),
  ).rejects.toThrow("Check failed");
  expect(left).toBe(false);
  expect(runner.outputs).toEqual({});
  expect(all[0]?.events).toEqual(["setup", "teardown"]);
});

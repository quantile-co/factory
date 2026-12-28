import { expect, it } from "vitest";
import { FakeFactoryApp } from "../adapters/fakes/fake-factory-app.ts";
import { FakeRepositoryGateway } from "../adapters/fakes/fake-repository-gateway.ts";
import {
  created,
  FakeUpgrader,
  report,
} from "../adapters/fakes/fake-upgrader.ts";
import type { Candidate } from "../types/upgrade.ts";
import { bisect, type RunDeps, run } from "./run.ts";
import type { Pass, PassResult } from "./upgrader.ts";

const candidate = (branchName: string): Candidate => ({
  branchName,
  sha: branchName,
  upgrades: [],
});

interface Job {
  readonly deps: RunDeps;
  readonly upgrader: FakeUpgrader;
  readonly gateway: FakeRepositoryGateway;
  readonly factoryApp: FakeFactoryApp;
  readonly logged: string[];
  readonly waited: number[];
}

// The first pass commits one branch per name, `renovate/<name>` at commit
// `<name>`; each batch pass commits renovate/batch at `batch:<names>`.
function job(
  names: readonly string[],
  answer: (pass: Pass) => Partial<PassResult> = () => ({}),
): Job {
  const branches = names.map((name) => `renovate/${name}`);
  const upgrader = new FakeUpgrader((pass) => ({
    ...(pass.name === "first"
      ? {
          log: names
            .map((name) => created(`renovate/${name}`, name))
            .join("\n"),
          report: report(...branches),
        }
      : {}),
    ...(pass.batch === undefined
      ? {}
      : {
          log: created(
            "renovate/batch",
            `batch:${pass.batch.map(({ sha }) => sha).join("+")}`,
          ),
        }),
    ...answer(pass),
  }));
  const gateway = new FakeRepositoryGateway();
  gateway.heads = names.map((name) => [`renovate/${name}`, name]);
  const factoryApp = new FakeFactoryApp();
  const logged: string[] = [];
  const waited: number[] = [];
  return {
    upgrader,
    gateway,
    factoryApp,
    logged,
    waited,
    deps: {
      upgrader,
      gateway,
      factoryApp,
      wait: async (milliseconds) => {
        waited.push(milliseconds);
      },
      log: (message) => {
        logged.push(message);
      },
    },
  };
}

it("splits failing batches depth first until each bad update fails alone", async () => {
  const merged: string[][] = [];
  const failing = await bisect(
    ["a", "b", "c", "d"].map(candidate),
    async (group) => {
      const names = group.map((c) => c.branchName);
      merged.push(names);
      return !names.includes("b") && !names.includes("c");
    },
  );
  expect(failing.map((c) => c.branchName)).toEqual(["b", "c"]);
  // Each half is rebuilt from the main the previous half left.
  expect(merged).toEqual([
    ["a", "b", "c", "d"],
    ["a", "b"],
    ["a"],
    ["b"],
    ["c", "d"],
    ["c"],
    ["d"],
  ]);
});

it("marks and checks each update, then merges them as one batch", async () => {
  const { deps, upgrader, gateway, factoryApp } = job(["a", "b"]);
  gateway.heads = [...gateway.heads, ["renovate/batch", "stale"]];
  expect(await run(deps)).toBe(true);
  expect(upgrader.passes.map(({ name }) => name)).toEqual([
    "first",
    "batch-1",
    "last",
  ]);
  expect(upgrader.passes[1]?.batch?.map(({ sha }) => sha)).toEqual(["a", "b"]);
  // The factory app marks what each pass committed before Check runs on it.
  expect(factoryApp.marked).toEqual([["a", "b"], ["batch:a+b"]]);
  expect(gateway.dispatched).toEqual([
    "renovate/a",
    "renovate/b",
    "renovate/batch",
  ]);
  expect(factoryApp.merged).toEqual(["batch:a+b"]);
  expect(gateway.deleted).toEqual(["renovate/batch"]);
});

it("ends after the first pass when no update branch is left", async () => {
  const { deps, upgrader, factoryApp, gateway } = job([]);
  expect(await run(deps)).toBe(true);
  expect(upgrader.passes.map(({ name }) => name)).toEqual(["first"]);
  expect(factoryApp.marked).toEqual([]);
  expect(gateway.dispatched).toEqual([]);
});

it("dispatches Check on a branch an earlier run left without one", async () => {
  // Nothing was committed in this run, so only the old branch is dispatched.
  const { deps, gateway } = job(["old"], (pass) =>
    pass.name === "first" ? { log: "" } : {},
  );
  const checkRun = gateway.checkRun.bind(gateway);
  let asked = 0;
  gateway.checkRun = async (sha) => {
    asked += 1;
    return asked === 1 ? undefined : checkRun(sha);
  };
  expect(await run(deps)).toBe(true);
  expect(gateway.dispatched).toEqual(["renovate/old", "renovate/batch"]);
});

it("leaves an update that fails Check on the dashboard, merges the rest and fails", async () => {
  const { deps, upgrader, gateway, factoryApp, logged } = job(["a", "b", "c"]);
  gateway.checks.set("a", { conclusion: "failure" });
  gateway.checks.set("b", { conclusion: "success", all: "failure" });
  expect(await run(deps)).toBe(false);
  expect(upgrader.passes[1]?.batch?.map(({ sha }) => sha)).toEqual(["c"]);
  expect(factoryApp.merged).toEqual(["batch:c"]);
  expect(logged).toContain(
    "::warning::Check failed on renovate/a: https://github.test/runs/0",
  );
  expect(logged).toContain(
    "::warning::The factory app's All on renovate/b is 'failure', not success",
  );
  expect(logged).toContain(
    "::error::renovate/a does not pass Check; it stays on the Dependency Dashboard",
  );
  // The last pass still runs, to prune and refresh the dashboard.
  expect(upgrader.passes.at(-1)?.name).toBe("last");
});

it("gives up on a Check that never starts or an All that never reports", async () => {
  const { deps, gateway, logged, waited, upgrader } = job(["a", "b"]);
  gateway.checks.set("a", {});
  gateway.checks.set("b", { conclusion: "success" });
  expect(await run(deps)).toBe(false);
  expect(logged).toContain("::warning::No Check run started on renovate/a (a)");
  expect(logged).toContain(
    "::warning::The factory app's All on renovate/b is 'missing', not success",
  );
  // Thirty tries, ten seconds apart, for each.
  expect(waited).toEqual(Array.from({ length: 60 }, () => 10_000));
  expect(upgrader.passes.map(({ name }) => name)).toEqual(["first"]);
});

it("waits for a running Check to end", async () => {
  const { deps, gateway, waited } = job(["a"]);
  const conclusion = gateway.conclusion.bind(gateway);
  let asked = 0;
  gateway.conclusion = async (run) => {
    asked += 1;
    return asked < 3 ? undefined : conclusion(run);
  };
  expect(await run(deps)).toBe(true);
  expect(waited).toEqual([15_000, 15_000]);
});

it("splits a batch that fails Check and keeps the update that fails alone", async () => {
  const { deps, upgrader, gateway, factoryApp, logged } = job(["a", "b", "c"]);
  for (const batch of ["batch:a+b+c", "batch:b+c", "batch:b"])
    gateway.checks.set(batch, { conclusion: "failure" });
  expect(await run(deps)).toBe(false);
  expect(
    upgrader.passes.map(({ name, batch }) => [
      name,
      batch?.map(({ sha }) => sha).join("+"),
    ]),
  ).toEqual([
    ["first", undefined],
    ["batch-1", "a+b+c"],
    ["batch-2", "a"],
    ["batch-3", "b+c"],
    ["batch-4", "b"],
    ["batch-5", "c"],
    ["last", undefined],
  ]);
  expect(factoryApp.merged).toEqual(["batch:a", "batch:c"]);
  expect(logged).toContain(
    "::error::renovate/b fails Check when rebuilt on main; it stays on the Dependency Dashboard",
  );
});

it("counts a batch Renovate could not build as failing", async () => {
  const { deps, factoryApp, logged } = job(["a"], (pass) =>
    pass.batch === undefined ? {} : { log: "", status: 1 },
  );
  expect(await run(deps)).toBe(false);
  expect(factoryApp.merged).toEqual([]);
  expect(logged).toContain("Renovate's batch-1 pass failed (1)");
  expect(logged).toContain(
    "::warning::Renovate could not build renovate/batch from renovate/a",
  );
});

it("checks the batch a failed pass still committed", async () => {
  const { deps, factoryApp } = job(["a"], (pass) =>
    pass.batch === undefined ? {} : { status: 1 },
  );
  expect(await run(deps)).toBe(true);
  expect(factoryApp.merged).toEqual(["batch:a"]);
});

it("fails, without splitting, when the factory app refuses a batch that passed", async () => {
  const { deps, upgrader, gateway, factoryApp, logged } = job(["a", "b"]);
  factoryApp.refused.add("batch:a+b");
  expect(await run(deps)).toBe(false);
  expect(upgrader.passes.map(({ name }) => name)).toEqual([
    "first",
    "batch-1",
    "last",
  ]);
  expect(gateway.deleted).toEqual([]);
  expect(logged).toContain(
    "::error::renovate/batch passed Check but the factory app did not fast-forward main to it",
  );
});

it("marks what a failed first pass committed, then stops", async () => {
  const { deps, upgrader, factoryApp, gateway, logged } = job(["a"], (pass) =>
    pass.name === "first" ? { status: 2, timedOut: true } : {},
  );
  await expect(run(deps)).rejects.toThrow("Renovate's first pass failed (2)");
  expect(factoryApp.marked).toEqual([["a"]]);
  expect(gateway.dispatched).toEqual(["renovate/a"]);
  expect(logged).toContain(
    "::error::Renovate's first pass did not finish in 15 minutes",
  );
  expect(upgrader.passes).toHaveLength(1);
});

it("stops when the first pass leaves no report", async () => {
  const { deps } = job(["a"], () => ({ report: undefined }));
  await expect(run(deps)).rejects.toThrow(
    "Renovate's first pass wrote no report",
  );
});

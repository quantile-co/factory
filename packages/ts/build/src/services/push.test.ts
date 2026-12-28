import { FakeRunner } from "@quantile-co/factory-runner/adapters/fakes/fake-runner.ts";
import { expect, it } from "vitest";
import { FakeRegistry } from "../adapters/fakes/fake-registry.ts";
import type { Pushable } from "../types/pushable.ts";
import { type PushDeps, push } from "./push.ts";

const commit = "a".repeat(40);
const output = JSON.stringify({
  "npm/factory-cli-1.2.3.tgz": "1".repeat(64),
  "npm/factory-check-1.2.3.tgz": "2".repeat(64),
  "ghcr/factory-web.image": "3".repeat(64),
});

function job(overrides: Partial<PushDeps> = {}): {
  deps: PushDeps;
  runner: FakeRunner;
  registry: FakeRegistry;
  steps: string[];
  logged: string[];
} {
  const runner = new FakeRunner();
  const registry = new FakeRegistry();
  const steps: string[] = [];
  const logged: string[] = [];
  return {
    runner,
    registry,
    steps,
    logged,
    deps: {
      runner,
      registry,
      requireSignedCommit: async () => {
        steps.push("signed commit");
      },
      fetch: async ({ name, sha256 }: Pushable) => {
        steps.push(`fetch ${name} ${sha256.slice(0, 1)}`);
        return `/work/${name}`;
      },
      log: (message) => logged.push(message),
      ...overrides,
    },
  };
}

it("checks the commit, then every file of its registry, then pushes them", async () => {
  const { deps, runner, registry, steps, logged } = job();
  await push(deps, "npm", output);

  expect(steps).toEqual([
    "signed commit",
    "fetch factory-cli-1.2.3.tgz 1",
    "fetch factory-check-1.2.3.tgz 2",
  ]);
  expect(registry.pushes).toEqual([
    {
      commit,
      files: [
        { name: "factory-cli-1.2.3.tgz", file: "/work/factory-cli-1.2.3.tgz" },
        {
          name: "factory-check-1.2.3.tgz",
          file: "/work/factory-check-1.2.3.tgz",
        },
      ],
    },
  ]);
  expect(logged).toEqual([
    `Pushed registry/factory-cli-1.2.3.tgz from ${commit}`,
    `Pushed registry/factory-check-1.2.3.tgz from ${commit}`,
  ]);
  expect(runner.summaries).toEqual([
    `Pushed for \`${commit}\`:\n- \`registry/factory-cli-1.2.3.tgz\`\n- \`registry/factory-check-1.2.3.tgz\`\n\nA maintainer approves each staged version.\n`,
  ]);
});

it("pushes nothing when one file is not the one Sign passed", async () => {
  const { deps, registry, runner } = job({
    fetch: async ({ name }) => {
      if (name.startsWith("factory-check"))
        throw new Error(`npm/${name} does not match the SHA-256 Sign passed`);
      return `/work/${name}`;
    },
  });
  await expect(push(deps, "npm", output)).rejects.toThrow(
    "does not match the SHA-256 Sign passed",
  );
  expect(registry.pushes).toEqual([]);
  expect(runner.summaries).toEqual([]);
});

it("fetches nothing for a commit that may not be pushed", async () => {
  const { deps, registry, steps } = job({
    requireSignedCommit: async () => {
      throw new Error(`${commit} is not a verified signed commit`);
    },
  });
  await expect(push(deps, "npm", output)).rejects.toThrow(
    "is not a verified signed commit",
  );
  expect(steps).toEqual([]);
  expect(registry.pushes).toEqual([]);
});

it("reads Sign's output before it asks anything of GitHub or the store", async () => {
  const { deps, steps } = job();
  await expect(push(deps, "npm", "")).rejects.toThrow(
    "Sign passed nothing to push",
  );
  await expect(
    push(deps, "npm", JSON.stringify({ "npm/../x.tgz": "1".repeat(64) })),
  ).rejects.toThrow("Invalid push entry npm/../x.tgz");
  expect(steps).toEqual([]);
});

it("pushes for a registry with no commit rule", async () => {
  const { deps, registry, steps } = job({ requireSignedCommit: undefined });
  await push(deps, "ghcr", output);
  expect(steps).toEqual(["fetch factory-web.image 3"]);
  expect(registry.pushes[0]?.files).toEqual([
    { name: "factory-web.image", file: "/work/factory-web.image" },
  ]);
});

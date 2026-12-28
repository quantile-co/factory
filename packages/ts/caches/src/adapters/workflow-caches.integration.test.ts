import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NamespaceArtifactStore } from "@quantile-co/factory-artifacts/adapters/namespace-artifact-store.ts";
import { workflowEnv } from "@quantile-co/factory-config/adapters/workflow-env.ts";
import { namespaceRunner } from "@quantile-co/factory-runner/adapters/namespace-runner.ts";
import { afterEach, expect, it } from "vitest";
import { run } from "../services/run.ts";
import { jobCaches, type Workflow } from "./workflow-caches.ts";

// A well-formed Nix public key; the Turbo proxy parses it.
const publicKey = `fixture:${Buffer.alloc(32, 1).toString("base64")}`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture(settings: NodeJS.ProcessEnv): {
  workflow: Workflow;
  calls: () => string;
} {
  const root = mkdtempSync(join(tmpdir(), "factory-workflow-caches-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const executable = (name: string, code: string): void => {
    const path = join(bin, name);
    writeFileSync(path, `#!${process.execPath}\n${code}`);
    chmodSync(path, 0o755);
  };
  executable(
    "nixcache",
    `
if (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);
const args = process.argv.slice(2), [host, port] = args[args.indexOf("-listen") + 1].split(":");
require("node:http").createServer((request, response) => response.end("StoreDir: /nix/store\\n")).listen(Number(port), host);
`,
  );
  // The runner's own identity issues the Turbo token; nothing else is allowed.
  executable(
    "nsc",
    `
const args = process.argv.slice(2);
if (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);
require("node:fs").appendFileSync(process.env.TEST_CALLS, "nsc " + args.join(" ") + "\\n");
if (args.join(" ") !== "cache turborepo setup --team main --token_duration 2h -o json") process.exit(86);
console.log(JSON.stringify({ api: "https://turbo.fixture", team: "main", token: "nsct_fixture" }));
`,
  );
  const calls = join(root, "calls");
  writeFileSync(calls, "");
  const env = workflowEnv({
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    RUNNER_TEMP: root,
    GITHUB_REPOSITORY: "quantile-co/factory",
    GITHUB_REPOSITORY_OWNER: "quantile-co",
    GITHUB_RUN_ID: "1",
    GITHUB_SHA: "0".repeat(40),
    GITHUB_WORKFLOW_REF:
      "quantile-co/factory/.github/workflows/check.yaml@refs/heads/main",
    GITHUB_WORKSPACE: root,
    NIX_CONFIG:
      "substituters = https://quantile-co.cachix.org\ntrusted-public-keys = fixture:public upstream:public",
    ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
    QUANTILE_FACTORY_NSC: join(bin, "nsc"),
    QUANTILE_FACTORY_NIXCACHE: join(bin, "nixcache"),
    QUANTILE_FACTORY_PUBLIC_KEY: publicKey,
    QUANTILE_FACTORY_UNSIGNED_DIR: "",
    NSC_CACHE_PATH: "",
    pnpm_config_store_dir: "",
    TEST_CALLS: calls,
    ...settings,
  });
  const { runner, nsc } = namespaceRunner(env, root);
  return {
    workflow: { env, runner, nsc, artifacts: new NamespaceArtifactStore(nsc) },
    calls: () => readFileSync(calls, "utf8"),
  };
}

// Jobs that run repository code only read: they never sign or copy to a
// cache and leave publishing to Sign.
it("runs a private repository's branch job with a runner-issued Turbo token and the Namespace Nix cache, publishes nothing, and always stops its proxy", async () => {
  const { workflow, calls } = fixture({
    QUANTILE_FACTORY_NIX_CACHE: "namespace",
  });
  const caches = jobCaches(workflow);
  // A branch names no unsigned directory, so it leaves nothing for Sign.
  expect(caches.leave).toBe(undefined);
  let url = "";
  for (const failure of [true, false]) {
    const result = run(
      { runner: workflow.runner, ...caches, log: () => undefined },
      async (jobEnv) => {
        expect(jobEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
        expect(jobEnv.ACTIONS_ID_TOKEN_REQUEST_URL).toBeUndefined();
        // Scripts never learn which cache Sign uses.
        expect(jobEnv.QUANTILE_FACTORY_NIX_CACHE).toBeUndefined();
        // Scripts reach Turbo only through the verifying proxy, which holds
        // the token; without an unsigned directory they only read.
        expect(jobEnv).toMatchObject({
          TURBO_API: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
          TURBO_TEAM: "main",
          TURBO_TOKEN: "local-proxy",
          TURBO_CACHE: "local:rw,remote:r",
        });
        expect(jobEnv.TURBO_RUN_SUMMARY).toBeUndefined();
        expect(jobEnv.NIX_CONFIG).toContain("https://quantile-co.cachix.org");
        expect(jobEnv.NIX_CONFIG).toContain(
          `extra-trusted-public-keys = ${publicKey}\nrequire-sigs = true`,
        );
        url =
          /extra-substituters = (http:\/\/127\.0\.0\.1:\d+)/.exec(
            jobEnv.NIX_CONFIG ?? "",
          )?.[1] ?? "";
        expect((await fetch(`${url}/nix-cache-info`)).ok).toBe(true);
        if (failure) throw new Error("Job failed");
        return "done";
      },
    );
    if (failure) await expect(result).rejects.toThrow("Job failed");
    else expect(await result).toBe("done");
    const probe = connect(Number(new URL(url).port), "127.0.0.1");
    try {
      await expect(
        once(probe, "connect", { signal: AbortSignal.timeout(2_000) }),
      ).rejects.toMatchObject({ code: "ECONNREFUSED" });
    } finally {
      probe.destroy();
    }
  }
  expect(calls()).toBe(
    "nsc cache turborepo setup --team main --token_duration 2h -o json\n".repeat(
      2,
    ),
  );
  // Each run starts and stops a real proxy (stop waits up to 3s, the probe up
  // to 2s), which outlasts Vitest's 5s default.
}, 30_000);

it("gives a public repository's job no Nix proxy, and a workflow without a Nix cache no caches", async () => {
  const cachix = fixture({ QUANTILE_FACTORY_NIX_CACHE: "cachix" });
  await run(
    {
      runner: cachix.workflow.runner,
      ...jobCaches(cachix.workflow),
      log: () => undefined,
    },
    async (jobEnv) => {
      expect(jobEnv.NIX_CONFIG).not.toContain("extra-substituters");
      expect(jobEnv.TURBO_TOKEN).toBe("local-proxy");
    },
  );
  const none = fixture({ QUANTILE_FACTORY_NIX_CACHE: "" });
  expect(jobCaches(none.workflow)).toEqual({ caches: [] });
  await run(
    {
      runner: none.workflow.runner,
      ...jobCaches(none.workflow),
      log: () => undefined,
    },
    async (jobEnv) => {
      expect(jobEnv.TURBO_API).toBeUndefined();
    },
  );
  expect(none.calls()).toBe("");
});

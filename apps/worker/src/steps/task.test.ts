import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { githubIdentity } from "../adapters/github.ts";
import { namespace } from "../adapters/namespace.ts";
import type { Runner } from "../types.ts";
import { processRunner, withNixCache } from "./task.ts";

const runner =
  (env: NodeJS.ProcessEnv) =>
  (work: string): Runner =>
    namespace(env, work, githubIdentity(env));

it("identifies the failed registry operation without exposing its arguments or output", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-registry-"));
  try {
    writeFileSync(
      join(root, "skopeo"),
      "#!/bin/sh\necho private >&2\nexit 17\n",
      {
        mode: 0o755,
      },
    );
    const run = processRunner({ PATH: root });
    for (const operation of ["login", "copy"]) {
      await expect(run("skopeo", [operation, "private"])).rejects.toMatchObject(
        {
          exitCode: 17,
          message: `skopeo ${operation} failed`,
        },
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("cancellation waits for process close and terminates owned wrapper descendants", async () => {
  const root = mkdtempSync(join(tmpdir(), "factory-workflow-cancel-"));
  try {
    const ready = join(root, "ready"),
      closed = join(root, "closed"),
      late = join(root, "late");
    const grandchild = join(root, "grandchild.cjs");
    writeFileSync(
      grandchild,
      `const fs=require("node:fs");process.on("SIGTERM",()=>{});setTimeout(()=>fs.writeFileSync(${JSON.stringify(late)},"escaped"),700);`,
    );
    const child = join(root, "child.cjs");
    writeFileSync(
      child,
      `const fs=require("node:fs"),{spawn}=require("node:child_process");process.on("SIGTERM",()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(closed)},"closed");process.exit(7)},250));spawn(process.execPath,[${JSON.stringify(grandchild)}],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(ready)},"ready");setInterval(()=>{},1000);`,
    );
    const abort = new AbortController();
    let settled = false;
    const running = (async () => {
      try {
        return await processRunner({ PATH: dirname(process.execPath) })(
          process.execPath,
          [child],
          { signal: abort.signal, logFile: join(root, "private.log") },
        );
      } catch (error: unknown) {
        return error;
      } finally {
        settled = true;
      }
    })();
    for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(10);
    expect(existsSync(ready)).toBe(true);
    abort.abort();
    await delay(75);
    expect(settled).toBe(false);
    expect(existsSync(closed)).toBe(false);
    expect(await running).toMatchObject({ exitCode: 7 });
    expect(readFileSync(closed, "utf8")).toBe("closed");
    await delay(600);
    expect(existsSync(late)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A well-formed Nix public key; the Turbo proxy parses it.
const publicKey = `fixture:${Buffer.alloc(32, 1).toString("base64")}`;

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "factory-nix-cache-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const executable = (name: string, code: string) => {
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
  executable(
    "nix",
    `
// Code jobs never sign or copy to a cache; any nix call fails the test.
require("node:fs").appendFileSync(process.env.TEST_CALLS, "nix " + process.argv.slice(2).join(" ") + "\\n");
process.exit(85);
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
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    CI: "",
    XDG_CACHE_HOME: root,
    TEST_WORKSPACE: "private-workspace",
    NIX_CONFIG:
      "substituters = https://quantile-co.cachix.org\ntrusted-public-keys = fixture:public upstream:public",
    GITHUB_REF: "refs/heads/main",
    RUNNER_TEMP: root,
    GITHUB_ENV: join(root, "environment"),
    QUANTILE_FACTORY_PUBLIC_KEY: publicKey,
    QUANTILE_FACTORY_NSC: join(bin, "nsc"),
    QUANTILE_FACTORY_NIXCACHE: join(bin, "nixcache"),
    ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
    TEST_CALLS: join(root, "calls"),
    // Build's own code job on main hands these tests an unsigned directory;
    // a branch job has none, and that is the case under test.
    QUANTILE_FACTORY_UNSIGNED_DIR: "",
  };
  writeFileSync(env.TEST_CALLS, "");
  return { root, env };
}

it("does not start a cache for other backends and keeps the job's token request out of task environments", async () => {
  const task = vi.fn(async (env: NodeJS.ProcessEnv) => {
    expect(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
    expect(env.NIX_CONFIG).toBe("existing config");
    return "done";
  });
  expect(
    await withNixCache(task, runner({}), {
      NIX_CONFIG: "existing config",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
    }),
  ).toBe("done");
  expect(task).toHaveBeenCalledOnce();
});

// Code jobs only read: even on main with a token request in the job, they
// never sign or copy to a cache and leave publishing to Sign.
it("wraps the task with a runner-issued Turbo token and the Namespace Nix cache, publishes nothing, and always stops its proxy", async () => {
  const f = await fixture();
  const env = {
    ...f.env,
    QUANTILE_FACTORY_NIX_CACHE: "namespace",
  };
  let url = "";
  try {
    for (const failure of [true, false]) {
      const result = withNixCache(
        async (taskEnv) => {
          expect(taskEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
          expect(taskEnv.ACTIONS_ID_TOKEN_REQUEST_URL).toBeUndefined();
          // Tasks reach Turbo only through the verifying proxy, which holds
          // the token; without an unsigned directory they only read.
          expect(taskEnv).toMatchObject({
            TURBO_API: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
            TURBO_TEAM: "main",
            TURBO_TOKEN: "local-proxy",
            TURBO_CACHE: "local:rw,remote:r",
          });
          expect(taskEnv.NIX_CONFIG).toContain(
            "https://quantile-co.cachix.org",
          );
          url =
            /extra-substituters = (http:\/\/127\.0\.0\.1:\d+)/.exec(
              taskEnv.NIX_CONFIG ?? "",
            )?.[1] ?? "";
          expect((await fetch(`${url}/nix-cache-info`)).ok).toBe(true);
          if (failure) throw new Error("Task failed");
          return "done";
        },
        runner(env),
        env,
      );
      if (failure) await expect(result).rejects.toThrow("Task failed");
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
    expect(readFileSync(env.TEST_CALLS, "utf8")).toBe(
      "nsc cache turborepo setup --team main --token_duration 2h -o json\n".repeat(
        2,
      ),
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
  // Each run starts and stops a real proxy (stop waits up to 3s, the probe up
  // to 2s), which outlasts Vitest's 5s default while Turbo runs every
  // package's tests at once.
}, 30_000);

it("gives Cachix repositories the Turbo cache without starting the Namespace Nix cache", async () => {
  const f = await fixture();
  try {
    const result = await withNixCache(
      async (taskEnv) => {
        expect(taskEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
        expect(taskEnv.NIX_CONFIG).toBe(f.env.NIX_CONFIG);
        expect(taskEnv.TURBO_TOKEN).toBe("local-proxy");
        return "done";
      },
      runner(f.env),
      { ...f.env, QUANTILE_FACTORY_NIX_CACHE: "cachix" },
    );
    expect(result).toBe("done");
    expect(readFileSync(f.env.TEST_CALLS, "utf8")).toBe(
      "nsc cache turborepo setup --team main --token_duration 2h -o json\n",
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

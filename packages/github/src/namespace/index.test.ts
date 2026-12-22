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
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { withNixCache } from "#namespace/index.ts";

// A well-formed Nix public key; the Turbo proxy parses it.
const publicKey = `fixture:${Buffer.alloc(32, 1).toString("base64")}`;

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "factory-namespace-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("No test port");
  const port = address.port;
  await new Promise<void>((done) => server.close(() => done()));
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
    TEST_ALLOWED: `http://127.0.0.1:${port}`,
    NIX_CONFIG:
      "substituters = https://quantile-co.cachix.org\ntrusted-public-keys = fixture:public upstream:public",
    GITHUB_REF: "refs/heads/main",
    RUNNER_TEMP: root,
    GITHUB_ENV: join(root, "environment"),
    NIX_CACHE_PUBLIC_KEY: publicKey,
    ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
    TEST_CALLS: join(root, "calls"),
  };
  writeFileSync(env.TEST_CALLS, "");
  return { root, port, env };
}

it("does not start a cache for other backends and keeps the job's token request out of task environments", async () => {
  const task = vi.fn(async (env: NodeJS.ProcessEnv) => {
    expect(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
    expect(env.NIX_CONFIG).toBe("existing config");
    return "done";
  });
  expect(
    await withNixCache(task, {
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
    NIX_CACHE_PROVIDER: "namespace",
    NIX_CACHE_PORT: String(f.port),
  };
  let directory = "";
  try {
    for (const failure of [true, false]) {
      const result = withNixCache(async (taskEnv) => {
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
        expect(taskEnv.NIX_CONFIG).toContain("https://quantile-co.cachix.org");
        expect(taskEnv.NIX_CONFIG).toContain(
          `extra-substituters = http://127.0.0.1:${f.port}`,
        );
        directory = taskEnv.NIXCACHE_STATE as string;
        if (failure) throw new Error("Task failed");
        return "done";
      }, env);
      if (failure) await expect(result).rejects.toThrow("Task failed");
      else expect(await result).toBe("done");
      const probe = connect(f.port, "127.0.0.1");
      try {
        await expect(
          once(probe, "connect", { signal: AbortSignal.timeout(2_000) }),
        ).rejects.toMatchObject({ code: "ECONNREFUSED" });
      } finally {
        probe.destroy();
      }
      expect(existsSync(directory)).toBe(false);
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
        expect(taskEnv.NIXCACHE_STATE).toBeUndefined();
        expect(taskEnv.NIX_CONFIG).toBe(f.env.NIX_CONFIG);
        expect(taskEnv.TURBO_TOKEN).toBe("local-proxy");
        return "done";
      },
      { ...f.env, NIX_CACHE_PROVIDER: "cachix" },
    );
    expect(result).toBe("done");
    expect(readFileSync(f.env.TEST_CALLS, "utf8")).toBe(
      "nsc cache turborepo setup --team main --token_duration 2h -o json\n",
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

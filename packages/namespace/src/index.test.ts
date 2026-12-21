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
import { createServer as createHttpServer } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { withNixCache } from "./index.ts";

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
const fs = require("node:fs"), args = process.argv.slice(2);
if (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);
if (args[0] === "key") {
  if (fs.readFileSync(0, "utf8") !== "fixture-private\\n") process.exit(81);
  console.log(process.env.NIX_CACHE_PUBLIC_KEY);
} else if (args[0] === "path-info") console.log("/nix/store/restored\\n/nix/store/built");
else if (args[0] === "copy") {
  const key = new URL(args[3]).searchParams.get("secret-key");
  if (fs.readFileSync(key, "utf8") !== "fixture-private\\n") process.exit(82);
  if ((fs.statSync(key).mode & 0o777) !== 0o600) process.exit(83);
  if (fs.readFileSync(0, "utf8") !== "/nix/store/restored\\n/nix/store/built\\n") process.exit(84);
  fs.writeFileSync(process.env.TEST_KEY_PATH, key);
  process.exit(Number(process.env.TEST_FAIL || "0"));
} else process.exit(85);
`,
  );
  // The signer keychain holds the exchanged token; Vault reveals the key only to it.
  executable(
    "nsc",
    `
const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2);
if (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);
if (args.slice(0, 3).join(" ") === "cache turborepo setup") {
  if (args.join(" ") !== "cache turborepo setup --team main --token_duration 2h -o json") process.exit(86);
  console.log(JSON.stringify({ api: "https://turbo.fixture", team: "main", token: "nsct_fixture" }));
  process.exit(0);
}
const keychain = path.join(process.env.XDG_CONFIG_HOME, "ns/keychain/signer.json");
if (args[0] === "auth") {
  if (args.join(" ") !== "auth exchange-oidc-token --keychain signer --tenant_id tenant_fixture --token github-jwt --duration 15m") process.exit(81);
  fs.mkdirSync(path.dirname(keychain), { recursive: true });
  fs.writeFileSync(keychain, "{}");
} else if (args.slice(0, 4).join(" ") === "--keychain signer vault export") {
  if (!fs.existsSync(keychain)) process.exit(82);
  if (fs.readFileSync(args[5], "utf8") !== "KEY=sec_fixture\\n") process.exit(83);
  fs.appendFileSync(process.env.TEST_SIGNER_HOMES, process.env.XDG_CONFIG_HOME + "\\n");
  const out = path.join(process.env.TMPDIR, "nsc-vault-export-1");
  fs.writeFileSync(out, "KEY=fixture-private\\n", { mode: 0o600 });
  console.log(out);
} else process.exit(84);
`,
  );
  const oidc = createHttpServer((request, response) => {
    const url = new URL(request.url ?? "", "http://127.0.0.1");
    if (
      request.headers.authorization !== "bearer github-request" ||
      url.searchParams.get("audience") !== "namespace-nix-signing"
    ) {
      response.statusCode = 403;
      response.end();
    } else response.end(JSON.stringify({ value: "github-jwt" }));
  });
  await new Promise<void>((done) => oidc.listen(0, "127.0.0.1", done));
  const oidcAddress = oidc.address();
  if (oidcAddress === null || typeof oidcAddress === "string")
    throw new Error("No OIDC port");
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
    NIX_CACHE_TENANT: "tenant_fixture",
    NIX_CACHE_SIGNING_SECRET: "sec_fixture",
    ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${oidcAddress.port}/token?api-version=2.0`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
    TEST_KEY_PATH: join(root, "key-path"),
    TEST_SIGNER_HOMES: join(root, "signer-homes"),
  };
  return { root, port, env, oidc };
}

it("does not start a cache for other backends and keeps the signer's token request out of task environments", async () => {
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

it("wraps the task with a runner-issued Turbo token, publishes restored paths with the Vault key, and always removes the key and stops its proxy", async () => {
  const f = await fixture();
  const env = {
    ...f.env,
    NIX_CACHE_PROVIDER: "namespace",
    NIX_CACHE_PORT: String(f.port),
  };
  let directory = "";
  try {
    for (const failure of ["task", "17", "0"]) {
      rmSync(env.TEST_KEY_PATH, { force: true });
      const result = withNixCache(
        async (taskEnv) => {
          expect(taskEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
          expect(taskEnv.ACTIONS_ID_TOKEN_REQUEST_URL).toBeUndefined();
          // Tasks reach Turbo only through the verifying proxy, which
          // holds the token; without an unsigned directory they only read.
          expect(taskEnv).toMatchObject({
            TURBO_API: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
            TURBO_TEAM: "main",
            TURBO_TOKEN: "local-proxy",
            TURBO_CACHE: "local:rw,remote:r",
          });
          expect(taskEnv.NIX_CONFIG).toContain(
            "https://quantile-co.cachix.org",
          );
          expect(taskEnv.NIX_CONFIG).toContain(
            `extra-substituters = http://127.0.0.1:${f.port}`,
          );
          directory = taskEnv.NIXCACHE_STATE as string;
          if (failure === "task") throw new Error("Task failed");
          return "done";
        },
        { ...env, TEST_FAIL: failure === "17" ? "17" : "0" },
      );
      if (failure === "0") expect(await result).toBe("done");
      else
        await expect(result).rejects.toThrow(
          failure === "task" ? "Task failed" : "exit 17",
        );
      const probe = connect(f.port, "127.0.0.1");
      try {
        await expect(
          once(probe, "connect", { signal: AbortSignal.timeout(2_000) }),
        ).rejects.toMatchObject({ code: "ECONNREFUSED" });
      } finally {
        probe.destroy();
      }
      expect(existsSync(directory)).toBe(false);
      if (failure === "task") expect(existsSync(env.TEST_KEY_PATH)).toBe(false);
      else
        expect(existsSync(readFileSync(env.TEST_KEY_PATH, "utf8"))).toBe(false);
    }
    const homes = readFileSync(env.TEST_SIGNER_HOMES, "utf8")
      .trim()
      .split("\n");
    expect(homes).toHaveLength(2);
    for (const home of homes) expect(existsSync(home)).toBe(false);
  } finally {
    f.oidc.close();
    rmSync(f.root, { recursive: true, force: true });
  }
  // Each of the three runs starts and stops a real proxy (stop waits up to 3s, the probe up to
  // 2s), which outlasts Vitest's 5s default while Turbo runs every package's tests at once.
}, 30_000);

it("gives Cachix publishers the Turbo cache without starting, signing or publishing the Namespace Nix cache", async () => {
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
    expect(existsSync(f.env.TEST_KEY_PATH)).toBe(false);
    expect(existsSync(f.env.TEST_SIGNER_HOMES)).toBe(false);
  } finally {
    f.oidc.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it.each([
  {
    job: "a fork job without a GitHub OIDC token",
    ref: "refs/heads/main",
    oidc: false,
  },
  { job: "a branch job", ref: "refs/heads/feature", oidc: true },
  { job: "a tag job", ref: "refs/tags/main", oidc: true },
])(
  "reads but does not publish from $job",
  async ({ ref, oidc }) => {
    const f = await fixture();
    const env: NodeJS.ProcessEnv = {
      ...f.env,
      NIX_CACHE_PROVIDER: "namespace",
      NIX_CACHE_PORT: String(f.port),
      GITHUB_REF: ref,
    };
    if (!oidc) {
      delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
      delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    }
    try {
      expect(await withNixCache(async () => "done", env)).toBe("done");
      expect(existsSync(env.TEST_KEY_PATH as string)).toBe(false);
      expect(existsSync(env.TEST_SIGNER_HOMES as string)).toBe(false);
    } finally {
      f.oidc.close();
      rmSync(f.root, { recursive: true, force: true });
    }
  },
  15_000,
);

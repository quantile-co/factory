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
import { expect, it } from "vitest";
import { namespaceCommand } from "../runner/namespace.ts";
import { createRunner } from "../runner/runner.ts";
import { namespaceTurbo, startNixcache } from "./namespace.ts";
import { nixHook } from "./nix.ts";
import { turboHook } from "./turbo.ts";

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
// Jobs that read never sign or copy to a cache; any nix call fails the test.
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
    ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:9/token",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "github-request",
    TEST_CALLS: join(root, "calls"),
  };
  writeFileSync(env.TEST_CALLS, "");
  const runner = createRunner({
    identity: {
      repository: "quantile-co/factory",
      owner: "quantile-co",
      run: "1",
      commit: "0".repeat(40),
      workflow: "check",
      workspace: root,
      token: async () => "token",
    },
    work: root,
    environment: env,
    login: async () => Promise.reject(new Error("Jobs that read never log in")),
    output: () => undefined,
    summary: () => undefined,
    mask: () => undefined,
  });
  const nsc = namespaceCommand(join(bin, "nsc"), root, env);
  // A branch job's hooks: no unsigned directory, so the caches only read.
  const hooks = [
    nixHook({
      start: async (signal) =>
        startNixcache(
          {
            nixcache: join(bin, "nixcache"),
            directory: join(root, "nixcache"),
            environment: env,
          },
          signal,
        ),
      publicKey,
    }),
    turboHook({
      cache: () => namespaceTurbo(nsc, "2h"),
      publicKey,
      unsigned: "",
      mask: () => undefined,
    }),
  ];
  return { root, env, runner, hooks };
}

// Jobs that run repository code only read: they never sign or copy to a
// cache and leave publishing to Sign.
it("runs the job with a runner-issued Turbo token and the Namespace Nix cache, publishes nothing, and always stops its proxy", async () => {
  const f = await fixture();
  let url = "";
  try {
    for (const failure of [true, false]) {
      const result = f.runner.run(f.hooks, async (jobEnv) => {
        expect(jobEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
        expect(jobEnv.ACTIONS_ID_TOKEN_REQUEST_URL).toBeUndefined();
        // Scripts reach Turbo only through the verifying proxy, which holds
        // the token; without an unsigned directory they only read.
        expect(jobEnv).toMatchObject({
          TURBO_API: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
          TURBO_TEAM: "main",
          TURBO_TOKEN: "local-proxy",
          TURBO_CACHE: "local:rw,remote:r",
        });
        expect(jobEnv.NIX_CONFIG).toContain("https://quantile-co.cachix.org");
        url =
          /extra-substituters = (http:\/\/127\.0\.0\.1:\d+)/.exec(
            jobEnv.NIX_CONFIG ?? "",
          )?.[1] ?? "";
        expect((await fetch(`${url}/nix-cache-info`)).ok).toBe(true);
        if (failure) throw new Error("Job failed");
        return "done";
      });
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
    expect(readFileSync(f.env.TEST_CALLS, "utf8")).toBe(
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

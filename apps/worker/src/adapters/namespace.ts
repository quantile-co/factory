// Namespace, the runner provider: its artifact areas, Vault, Turbo cache and
// Nix cache, all through nsc and nixcache. Every job's runner has its own
// Namespace identity, which can read and write both artifact areas and get
// cache tokens. Only Sign and Push > npm log in with a GitHub OIDC token,
// which a trust relationship accepts only from their own environment, sign
// or push. It imports only Node built-ins, so jobs run it with a pinned Node.
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TurboCache } from "../cache/turbo.ts";
import type { Area, Identity, Runner } from "../types.ts";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string")
    throw new Error("No free loopback port");
  return address.port;
}

/**
 * Namespace's implementation of the Runner interface. `env` supplies the
 * pinned nsc and nixcache (QUANTILE_FACTORY_NSC and _NIXCACHE, else the dev
 * shell's), `work` holds nsc's keychains, removed when the job ends, and
 * `identity` supplies the OIDC tokens login exchanges.
 */
export function namespace(
  env: NodeJS.ProcessEnv,
  work: string,
  identity: Identity,
  keychain?: string,
): Runner {
  const nsc = env.QUANTILE_FACTORY_NSC ?? "nsc";
  const nixcache = env.QUANTILE_FACTORY_NIXCACHE ?? "nixcache";
  // nsc never sees the job's OIDC request; login passes it a token instead.
  const nscEnv: NodeJS.ProcessEnv = {
    ...env,
    XDG_CONFIG_HOME: work,
    TMPDIR: work,
  };
  delete nscEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete nscEnv.ACTIONS_ID_TOKEN_REQUEST_URL;
  const run = (args: readonly string[]): string =>
    execFileSync(
      nsc,
      keychain === undefined ? args : ["--keychain", keychain, ...args],
      {
        encoding: "utf8",
        env: nscEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trim();
  const nixcacheRun = async (directory: string) => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    mkdirSync(directory, { recursive: true });
    // nixcache's diagnostics may name credentials, so they stay in a file.
    const log = openSync(join(directory, "nixcache.log"), "a", 0o600);
    const persisted = env.NSC_CACHE_PATH ?? "";
    const child = spawn(
      nixcache,
      [
        "-foreground",
        "-listen",
        `127.0.0.1:${port}`,
        "-cache_dir",
        persisted === ""
          ? join(directory, "nixcache")
          : join(persisted, "nixcache"),
        "-cache-upstream=persist",
      ],
      { env: nscEnv, stdio: ["ignore", log, log] },
    );
    closeSync(log);
    let exited = false;
    child.once("exit", () => {
      exited = true;
    });
    child.once("error", () => {
      exited = true;
    });
    const stop = async () => {
      if (exited) return;
      child.kill("SIGTERM");
      for (let i = 0; i < 30 && !exited; i++) await delay(100);
      if (!exited) child.kill("SIGKILL");
    };
    return { url, stop, exited: () => exited };
  };
  const runner: Runner = {
    download: (area: Area, path: string, file: string) => {
      try {
        run(["artifact", "download", path, file, "--namespace", area]);
        return true;
      } catch (error) {
        // execFileSync's errors carry the child's output.
        const { stdout, stderr } = error as {
          stdout?: string;
          stderr?: string;
        };
        if (`${stdout}${stderr}`.includes("not found in namespace"))
          return false;
        throw new Error(`Could not download ${path} from ${area}`);
      }
    },
    upload: (area, path, file, expires) => {
      run([
        "artifact",
        "upload",
        file,
        path,
        "--namespace",
        area,
        ...(expires === undefined ? [] : ["--expires_in", expires]),
      ]);
    },
    turbo: (duration) => {
      // nsc's JSON output has these fields; the check below rejects missing ones.
      const setup = JSON.parse(
        run([
          "cache",
          "turborepo",
          "setup",
          "--team",
          "main",
          "--token_duration",
          duration,
          "-o",
          "json",
        ]),
      ) as Partial<TurboCache>;
      const { api = "", team = "", token = "" } = setup;
      if (api === "" || team === "" || token === "")
        throw new Error("Namespace returned no Turbo cache token");
      return { api, team, token };
    },
    login: async (audience) => {
      const tenant = env.QUANTILE_FACTORY_NAMESPACE_TENANT ?? "";
      if (tenant === "")
        throw new Error("Missing QUANTILE_FACTORY_NAMESPACE_TENANT");
      run([
        "auth",
        "exchange-oidc-token",
        "--keychain",
        audience,
        "--tenant_id",
        tenant,
        "--token",
        await identity.token(audience),
        "--duration",
        "15m",
      ]);
      return namespace(env, work, identity, audience);
    },
    reveal: (object) => {
      const envdef = join(work, `${keychain ?? "runner"}.envdef`);
      writeFileSync(envdef, `VALUE=${object}\n`, { mode: 0o600 });
      const exported = run(["vault", "export", "--envdef", envdef])
        .split("\n")
        .at(-1);
      if (exported?.startsWith(work) !== true)
        throw new Error("Unexpected Vault export path");
      const value = /^VALUE=(.+)$/m.exec(readFileSync(exported, "utf8"))?.[1];
      rmSync(exported, { force: true });
      if (value === undefined || value.trim() === "")
        throw new Error(`Vault object ${object} is empty`);
      return value.trim();
    },
    startNixCache: async (directory, signal) => {
      const proxy = await nixcacheRun(directory);
      try {
        for (let attempt = 0; ; attempt++) {
          signal?.throwIfAborted();
          if (proxy.exited()) throw new Error("nixcache exited");
          try {
            const response = await fetch(`${proxy.url}/nix-cache-info`, {
              signal: AbortSignal.timeout(2_000),
            });
            await response.body?.cancel();
            if (response.ok) break;
          } catch {
            /* Not listening yet. */
          }
          if (attempt > 150) throw new Error("nixcache did not become ready");
          await delay(100);
        }
      } catch (error) {
        await proxy.stop();
        throw error;
      }
      return { url: proxy.url, stop: proxy.stop };
    },
    // nixcache stores what it receives in the workspace's Nix cache, with
    // the runner's own Namespace identity.
    pushNix: async (directory, paths) => {
      const proxy = await runner.startNixCache(join(work, "nixcache"));
      try {
        const put = async (
          path: string,
          body: string | Buffer,
          type: string,
        ) => {
          const response = await fetch(`${proxy.url}/${path}`, {
            method: "PUT",
            headers: { "Content-Type": type },
            body: typeof body === "string" ? body : new Uint8Array(body),
          });
          if (!response.ok)
            throw new Error(
              `Nix cache upload of ${path} failed (${response.status})`,
            );
        };
        for (const { nar, narinfo, text } of paths) {
          await put(
            nar,
            readFileSync(join(directory, nar)),
            "application/x-nix-nar",
          );
          await put(narinfo, text, "text/x-nix-narinfo");
        }
      } finally {
        await proxy.stop();
      }
    },
  };
  return runner;
}

// Namespace's caches, for private repositories: the workspace's Nix cache,
// reached through a local nixcache proxy with the runner's own Namespace
// identity, and its Turbo cache, through a short-lived token nsc issues.
// Sign pushes narinfos signed with the cache signing key; readers require it.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Command } from "../runner/types.ts";
import { field, fingerprint } from "./nix.ts";
import type { NixCache, TurboCache } from "./types.ts";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string")
    throw new Error("No free loopback port");
  return address.port;
}

/** A short-lived token for Namespace's Turbo cache, valid for `duration`. */
export function namespaceTurbo(nsc: Command, duration: string): TurboCache {
  // nsc's JSON output has these fields; the check below rejects missing ones.
  const setup = JSON.parse(
    nsc([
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
}

export interface NixcacheOptions {
  /** The nixcache binary. */
  readonly nixcache: string;
  /** Where the proxy keeps its log and, without `persisted`, its cache. */
  readonly directory: string;
  /** The volume's cache directory, NSC_CACHE_PATH, if the job has one. */
  readonly persisted?: string;
  /** nixcache's environment: the runner's own Namespace identity, never the OIDC request. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

/** Start a local proxy for the workspace's Nix cache; returns its URL and stop. */
export async function startNixcache(
  options: NixcacheOptions,
  signal?: AbortSignal,
): Promise<{ url: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  mkdirSync(options.directory, { recursive: true });
  const env = { ...options.environment };
  delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
  // nixcache's diagnostics may name credentials, so they stay in a file.
  const log = openSync(join(options.directory, "nixcache.log"), "a", 0o600);
  const persisted = options.persisted ?? "";
  const child = spawn(
    options.nixcache,
    [
      "-foreground",
      "-listen",
      `127.0.0.1:${port}`,
      "-cache_dir",
      join(persisted === "" ? options.directory : persisted, "nixcache"),
      "-cache-upstream=persist",
    ],
    { env, stdio: ["ignore", log, log] },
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
  try {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      if (exited) throw new Error("nixcache exited");
      try {
        const response = await fetch(`${url}/nix-cache-info`, {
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
    await stop();
    throw error;
  }
  return { url, stop };
}

/** The workspace's Nix cache; nixcache stores what it receives there. */
export function namespaceNixCache(options: NixcacheOptions): NixCache {
  return {
    signs: true,
    push: async (directory, infos, signer) => {
      if (signer === undefined)
        throw new Error("The Namespace Nix cache needs signed narinfos");
      const proxy = await startNixcache(options);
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
        for (const info of infos) {
          const nar = field(info, "URL");
          await put(
            nar,
            readFileSync(join(directory, nar)),
            "application/x-nix-nar",
          );
          await put(
            info.file,
            `${info.text.trimEnd()}\nSig: ${signer(fingerprint(info))}\n`,
            "text/x-nix-narinfo",
          );
        }
      } finally {
        await proxy.stop();
      }
    },
  };
}

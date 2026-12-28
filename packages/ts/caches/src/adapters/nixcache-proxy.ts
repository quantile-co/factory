// nixcache, Namespace's proxy for the workspace's Nix cache. A job starts it
// with the runner's own Namespace identity and waits until it answers; an
// Amp orb runs it in the foreground with a token it exchanged.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  if (address === null || typeof address === "string")
    throw new Error("No free loopback port");
  return address.port;
}

/** How a job runs nixcache. */
export interface NixcacheProcess {
  /** The nixcache binary. */
  readonly nixcache: string;
  /** Where the proxy keeps its log and, without `persisted`, its cache. */
  readonly directory: string;
  /** The volume's cache directory, NSC_CACHE_PATH, if the job has one. */
  readonly persisted?: string;
  /** nixcache's environment: the runner's own Namespace identity, never the OIDC request. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

/** Whether the proxy at `url` serves its cache info yet. */
async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/nix-cache-info`, {
      signal: AbortSignal.timeout(2_000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    // Not listening yet.
    return false;
  }
}

/** Start a local proxy for the workspace's Nix cache; returns its URL and stop. */
export async function startNixcache(
  options: NixcacheProcess,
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
  const stop = async (): Promise<void> => {
    if (exited) return;
    child.kill("SIGTERM");
    for (let i = 0; i < 30 && !exited; i++) await delay(100);
    if (!exited) child.kill("SIGKILL");
  };
  try {
    for (let attempt = 0; !(await answers(url)); attempt++) {
      signal?.throwIfAborted();
      if (exited) throw new Error("nixcache exited");
      if (attempt > 150) throw new Error("nixcache did not become ready");
      await delay(100);
    }
  } catch (error) {
    await stop();
    throw error;
  }
  return { url, stop };
}

/** How an orb's service runs nixcache. */
export interface NixcacheService {
  /** The loopback port Nix reads from. */
  readonly port: number;
  readonly cacheDirectory: string;
  /** nixcache's environment, with the token file it reads once. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** Stop it after this many milliseconds, before its token ends. */
  readonly lifetime: number;
}

/**
 * Run nixcache in the foreground, read-only and with no upstream; resolves
 * with its exit status, or undefined when it reached the end of its lifetime.
 */
export async function runNixcache(
  options: NixcacheService,
): Promise<number | undefined> {
  const proxy = spawn(
    "nixcache",
    [
      "-foreground",
      "-listen",
      `127.0.0.1:${options.port}`,
      "-cache_dir",
      options.cacheDirectory,
      "-cache-upstream=off",
    ],
    { env: options.environment, stdio: "inherit" },
  );
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    proxy.kill("SIGTERM");
  }, options.lifetime);
  const status = await new Promise<number>((resolve) => {
    proxy.on("error", () => {
      resolve(127);
    });
    proxy.on("exit", (code) => {
      resolve(code ?? 1);
    });
  });
  clearTimeout(timer);
  return expired ? undefined : status;
}

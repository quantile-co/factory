// The Turbo cache on the volume and the remote one. Any branch can write
// both, so the volume check keeps only the entries main listed, and scripts
// read the remote cache through a local proxy that accepts only artifacts
// main's Sign job signed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Hook } from "../runner/types.ts";
import { keyVerifier } from "./key.ts";
import {
  entries,
  fileSha256,
  isFile,
  remove,
  sha256,
  turboHash,
} from "./manifest.ts";
import type { Entries, Signer, TurboCache } from "./types.ts";

/** Turbo task hashes in the run summaries TURBO_RUN_SUMMARY wrote. */
function turboRunHashes(runs: string): string[] {
  return entries(runs)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      // Turbo's run summary lists each task's hash.
      const summary = JSON.parse(readFileSync(join(runs, name), "utf8")) as {
        tasks?: { hash?: unknown }[];
      };
      return (summary.tasks ?? []).flatMap((task) =>
        typeof task.hash === "string" ? [task.hash] : [],
      );
    });
}
/** The local cache entries of the Turbo tasks this run used. */
export function turboReport(cache: string, runs: string): Entries {
  const report: Entries = {};
  for (const hash of turboRunHashes(runs)) {
    const body = join(cache, `${hash}.tar.zst`);
    if (turboHash.test(hash) && isFile(body)) report[hash] = fileSha256(body);
  }
  return report;
}
/**
 * Keep only listed Turbo bodies. A local hit also needs `<hash>-meta.json`,
 * whose contents Turbo doesn't check, so it is rewritten rather than kept.
 */
export function checkTurbo(
  cache: string,
  listed: Readonly<Entries>,
): { kept: number; deleted: number } {
  const kept: string[] = [];
  let deleted = 0;
  for (const name of entries(cache)) {
    const path = join(cache, name);
    const hash = /^([0-9a-f]+)\.tar\.zst$/.exec(name)?.[1];
    if (
      hash !== undefined &&
      listed[hash] !== undefined &&
      isFile(path) &&
      listed[hash] === fileSha256(path)
    )
      kept.push(hash);
    else if (!/^[0-9a-f]+-meta\.json$/.test(name)) {
      remove(path);
      deleted++;
    }
  }
  for (const name of entries(cache))
    if (name.endsWith("-meta.json")) remove(join(cache, name));
  for (const hash of kept)
    writeFileSync(
      join(cache, `${hash}-meta.json`),
      JSON.stringify({ hash, duration: 0 }),
    );
  return { kept: kept.length, deleted };
}

// The Turbo cache. Any branch can write the remote cache, so readers go
// through a local proxy that accepts only artifacts main's Sign job signed:
// the signature covers the team, the artifact's hash and the SHA-256 of its
// body, so an altered artifact or one replayed under another hash is a miss.
// Nothing written through the proxy reaches the cache. On main, it keeps
// Turbo's uploads in a directory that the Sign job signs and pushes.

export interface TurboProxy {
  readonly url: string;
  readonly close: () => Promise<void>;
}
// The Sign job signs exactly this text.
export function turboMessage(team: string, hash: string, body: Buffer): string {
  return `quantile_factory_turbo_1;${team};${hash};sha256:${sha256(body)}`;
}

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Node owns IncomingMessage, a mutable stream.
async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  // Node streams HTTP request bodies as Buffers unless an encoding is set.
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
function readOwn(directory: string, hash: string): Buffer | undefined {
  try {
    return readFileSync(join(directory, hash));
  } catch {
    return undefined;
  }
}

export async function startTurboProxy(
  cache: TurboCache,
  publicKey: string,
  // Set only on main: keep uploads here for the Sign job.
  unsignedDir = "",
): Promise<TurboProxy> {
  const check = keyVerifier(publicKey);
  const trusted = (hash: string, body: Buffer, tag: string) =>
    check(turboMessage(cache.team, hash, body), tag);
  const upstream = cache.api.replace(/\/+$/, "");
  if (unsignedDir !== "") mkdirSync(unsignedDir, { recursive: true });
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const method = request.method ?? "GET";
        const match = /^\/v8\/artifacts\/([0-9A-Za-z_-]+)$/.exec(url.pathname);
        const hash =
          match?.[1] === undefined || ["status", "events"].includes(match[1])
            ? undefined
            : match[1];
        if (hash !== undefined && method === "PUT" && unsignedDir !== "") {
          const body = await readBody(request);
          writeFileSync(join(unsignedDir, hash), body);
          const duration = request.headers["x-artifact-duration"];
          if (typeof duration === "string" && /^[0-9]+$/.test(duration))
            writeFileSync(join(unsignedDir, `${hash}.duration`), duration);
          response.statusCode = 202;
          response.end();
          return;
        }
        if (hash !== undefined && method !== "GET" && method !== "HEAD") {
          response.statusCode = 403;
          response.end();
          return;
        }
        if (hash !== undefined && unsignedDir !== "") {
          // This job's own uploads; Sign hasn't pushed them yet.
          const own = readOwn(unsignedDir, hash);
          if (own !== undefined) {
            response.statusCode = 200;
            response.setHeader("content-type", "application/octet-stream");
            response.end(method === "HEAD" ? undefined : own);
            return;
          }
        }
        if (method !== "GET" && method !== "HEAD") {
          // Usage events and anything else that writes stay local.
          await readBody(request);
          response.statusCode = 200;
          response.end();
          return;
        }
        const upstreamResponse = await fetch(
          `${upstream}${url.pathname}${url.search}`,
          { method, headers: { authorization: `Bearer ${cache.token}` } },
        );
        if (hash === undefined) {
          // The status check and other reads pass through unchanged.
          response.statusCode = upstreamResponse.status;
          const responseType = upstreamResponse.headers.get("content-type");
          if (responseType !== null)
            response.setHeader("content-type", responseType);
          response.end(Buffer.from(await upstreamResponse.arrayBuffer()));
          return;
        }
        const tag = upstreamResponse.headers.get("x-artifact-tag");
        if (!upstreamResponse.ok || tag === null) {
          await upstreamResponse.body?.cancel();
          response.statusCode = 404;
          response.end();
          return;
        }
        if (method === "HEAD") {
          // A HEAD has no body to check; the GET that follows checks it.
          response.statusCode = 200;
          response.end();
          return;
        }
        const artifact = Buffer.from(await upstreamResponse.arrayBuffer());
        if (!trusted(hash, artifact, tag)) {
          console.error(
            `Turbo cache: rejected unsigned or altered artifact ${hash}`,
          );
          response.statusCode = 404;
          response.end();
          return;
        }
        response.statusCode = 200;
        response.setHeader("content-type", "application/octet-stream");
        const duration = upstreamResponse.headers.get("x-artifact-duration");
        if (duration !== null)
          response.setHeader("x-artifact-duration", duration);
        response.end(artifact);
      } catch {
        if (!response.headersSent) response.statusCode = 502;
        response.end();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Turbo cache proxy has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Sign and upload each Turbo artifact in `directory`; returns the count. */
export async function pushTurbo(
  directory: string,
  cache: TurboCache,
  signer: Signer,
): Promise<number> {
  const hashes = entries(directory).filter((name) =>
    /^[0-9A-Za-z_-]+$/.test(name),
  );
  for (const hash of hashes) {
    const body = readFileSync(join(directory, hash));
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cache.token}`,
      "Content-Type": "application/octet-stream",
      "x-artifact-tag": signer(turboMessage(cache.team, hash, body)),
    };
    const duration = join(directory, `${hash}.duration`);
    if (isFile(duration))
      headers["x-artifact-duration"] = readFileSync(duration, "utf8").trim();
    const url = new URL(
      `${cache.api.replace(/\/+$/, "")}/v8/artifacts/${hash}`,
    );
    url.searchParams.set("slug", cache.team);
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: new Uint8Array(body),
    });
    if (!response.ok)
      throw new Error(`Turbo upload of ${hash} failed (${response.status})`);
  }
  return hashes.length;
}

/**
 * The Turbo cache around a job's script: a verifying proxy that holds the
 * remote cache's token. On main, `unsigned` keeps Turbo's uploads for Sign;
 * without a public key, Turbo stays local.
 */
export function turboHook(options: {
  readonly cache: () => TurboCache;
  readonly publicKey: string;
  readonly unsigned: string;
  readonly mask: (secret: string) => void;
}): Hook {
  return {
    setup: async () => {
      if (options.publicKey === "") return { env: { TURBO_CACHE: "local:rw" } };
      const cache = options.cache();
      options.mask(cache.token);
      const proxy = await startTurboProxy(
        cache,
        options.publicKey,
        options.unsigned,
      );
      return {
        env: {
          TURBO_API: proxy.url,
          TURBO_TEAM: cache.team,
          TURBO_TOKEN: "local-proxy",
          // On main, a job reads only the remote cache, whose artifacts the
          // proxy verifies; the local cache on the shared volume is unverified.
          TURBO_CACHE:
            options.unsigned === "" ? "local:rw,remote:r" : "local:w,remote:rw",
        },
        teardown: proxy.close,
      };
    },
  };
}

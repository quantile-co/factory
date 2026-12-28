// The Turbo remote cache's local proxy. Any branch can write the remote
// cache, so readers go through this proxy, which accepts only artifacts
// main's Sign job signed: the signature covers the team, the artifact's hash
// and the SHA-256 of its body, so an altered artifact or one replayed under
// another hash is a miss. Nothing written through the proxy reaches the
// cache. On main, it keeps Turbo's uploads in a directory that the Sign job
// signs and pushes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { TurboAccess } from "../services/turbo-remote.ts";
import { turboMessage } from "../types/manifest.ts";
import { NixVerifier } from "./nix-signer.ts";

export interface TurboProxy {
  readonly url: string;
  readonly close: () => Promise<void>;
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

interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string | null>>;
  readonly body?: Buffer;
}

interface ProxyOptions {
  readonly cache: TurboAccess;
  readonly verifier: NixVerifier;
  /** Set only on main: keep uploads here for the Sign job. */
  readonly unsignedDir: string;
}

const octets = { "content-type": "application/octet-stream" };

/** The artifact hash a request path names, if it names one. */
function artifactHash(pathname: string): string | undefined {
  const name = /^\/v8\/artifacts\/([0-9A-Za-z_-]+)$/.exec(pathname)?.[1];
  return name === undefined || ["status", "events"].includes(name)
    ? undefined
    : name;
}

// On main, Turbo's upload stays in the directory Sign signs and pushes.
async function keepUpload(
  unsignedDir: string,
  hash: string,
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Node owns IncomingMessage, a mutable stream.
  request: IncomingMessage,
): Promise<Reply> {
  writeFileSync(join(unsignedDir, hash), await readBody(request));
  const duration = request.headers["x-artifact-duration"];
  if (typeof duration === "string" && /^[0-9]+$/.test(duration))
    writeFileSync(join(unsignedDir, `${hash}.duration`), duration);
  return { status: 202 };
}

/** The remote cache's artifact `hash`, only if main's Sign job signed it. */
async function signedArtifact(
  options: ProxyOptions,
  hash: string,
  method: string,
  upstream: Response,
): Promise<Reply> {
  const { cache, verifier } = options;
  const tag = upstream.headers.get("x-artifact-tag");
  if (!upstream.ok || tag === null) {
    await upstream.body?.cancel();
    return { status: 404 };
  }
  // A HEAD has no body to check; the GET that follows checks it.
  if (method === "HEAD") return { status: 200 };
  const artifact = Buffer.from(await upstream.arrayBuffer());
  if (
    !verifier.verify(
      turboMessage(cache.team, hash, verifier.digest(artifact)),
      tag,
    )
  ) {
    console.error(`Turbo cache: rejected unsigned or altered artifact ${hash}`);
    return { status: 404 };
  }
  return {
    status: 200,
    headers: {
      ...octets,
      "x-artifact-duration": upstream.headers.get("x-artifact-duration"),
    },
    body: artifact,
  };
}

/** A read from the remote cache: artifacts verified, the rest unchanged. */
async function read(
  options: ProxyOptions,
  hash: string | undefined,
  method: string,
  url: Readonly<URL>,
): Promise<Reply> {
  const { cache } = options;
  const upstream = await fetch(
    `${cache.api.replace(/\/+$/, "")}${url.pathname}${url.search}`,
    { method, headers: { authorization: `Bearer ${cache.token}` } },
  );
  if (hash !== undefined)
    return signedArtifact(options, hash, method, upstream);
  // The status check and other reads pass through unchanged.
  return {
    status: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") },
    body: Buffer.from(await upstream.arrayBuffer()),
  };
}

async function answer(
  options: ProxyOptions,
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Node owns IncomingMessage, a mutable stream.
  request: IncomingMessage,
): Promise<Reply> {
  const { unsignedDir } = options;
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const method = request.method ?? "GET";
  const reads = method === "GET" || method === "HEAD";
  const hash = artifactHash(url.pathname);
  if (hash !== undefined && method === "PUT" && unsignedDir !== "")
    return keepUpload(unsignedDir, hash, request);
  if (hash !== undefined && !reads) return { status: 403 };
  // This job's own uploads; Sign hasn't pushed them yet.
  const own =
    hash === undefined || unsignedDir === ""
      ? undefined
      : readOwn(unsignedDir, hash);
  if (own !== undefined)
    return {
      status: 200,
      headers: octets,
      body: method === "HEAD" ? undefined : own,
    };
  if (!reads) {
    // Usage events and anything else that writes stay local.
    await readBody(request);
    return { status: 200 };
  }
  return read(options, hash, method, url);
}

export async function startTurboProxy(
  cache: TurboAccess,
  publicKey: string,
  // Set only on main: keep uploads here for the Sign job.
  unsignedDir = "",
): Promise<TurboProxy> {
  const options = { cache, verifier: new NixVerifier(publicKey), unsignedDir };
  if (unsignedDir !== "") mkdirSync(unsignedDir, { recursive: true });
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const reply = await answer(options, request);
        response.statusCode = reply.status;
        for (const [name, value] of Object.entries(reply.headers ?? {}))
          if (value !== null) response.setHeader(name, value);
        response.end(reply.body);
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

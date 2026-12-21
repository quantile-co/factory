// A local proxy in front of the Namespace Turbo cache. Any branch can write
// that cache, so readers accept only artifacts that main's Sign job signed:
// the signature covers the team, the artifact's hash and the SHA-256 of its
// body, so an altered artifact or one replayed under another hash is a miss.
// Nothing written through the proxy reaches the cache. On main, it keeps
// Turbo's uploads in a directory that the Sign job signs and pushes.
// It imports only Node built-ins so Amp orbs can run this file directly.
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface TurboProxy {
  readonly url: string;
  readonly close: () => Promise<void>;
}

// The Sign job signs exactly this text.
export function turboMessage(team: string, hash: string, body: Buffer): string {
  const digest = createHash("sha256").update(body).digest("hex");
  return `turbo-artifact-1;${team};${hash};sha256:${digest}`;
}

// The key is a Nix public key: name:base64(32-byte Ed25519 key). Artifact
// tags are name:base64(signature).
export function turboVerifier(
  publicKey: string,
): (team: string, hash: string, body: Buffer, tag: string) => boolean {
  const separator = publicKey.indexOf(":");
  const name = publicKey.slice(0, separator);
  const raw = Buffer.from(publicKey.slice(separator + 1), "base64");
  if (separator < 1 || raw.length !== 32)
    throw new Error("Invalid Turbo cache public key");
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
    format: "jwk",
  });
  return (team, hash, body, tag) => {
    const [tagName, signature, extra] = tag.split(":");
    if (tagName !== name || signature === undefined || extra !== undefined)
      return false;
    return verify(
      null,
      Buffer.from(turboMessage(team, hash, body)),
      key,
      Buffer.from(signature, "base64"),
    );
  };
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

export async function startTurboProxy(options: {
  readonly upstream: string;
  readonly token: string;
  readonly team: string;
  readonly publicKey: string;
  readonly port?: number;
  // Set only on main: keep uploads here for the Sign job.
  readonly unsignedDir?: string;
}): Promise<TurboProxy> {
  const trusted = turboVerifier(options.publicKey);
  const upstream = options.upstream.replace(/\/+$/, "");
  const unsignedDir = options.unsignedDir ?? "";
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
          { method, headers: { authorization: `Bearer ${options.token}` } },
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
        if (!trusted(options.team, hash, artifact, tag)) {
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
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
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

// Amp orbs run this file with TURBO_UPSTREAM, TURBO_TOKEN, TURBO_TEAM,
// TURBO_PUBLIC_KEY and TURBO_PROXY_PORT set; it serves until stopped.
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const env = process.env;
  const proxy = await startTurboProxy({
    upstream: env.TURBO_UPSTREAM ?? "",
    token: env.TURBO_TOKEN ?? "",
    team: env.TURBO_TEAM ?? "",
    publicKey: env.TURBO_PUBLIC_KEY ?? "",
    port: Number(env.TURBO_PROXY_PORT ?? "0"),
  });
  console.log(`Turbo cache proxy at ${proxy.url}`);
}

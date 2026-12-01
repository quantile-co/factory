import { request } from "node:http";
import { Agent } from "undici";

// A 101 from tailscaled is a tunnel. Never honor Dial-Self: that response
// means the daemon did not select a Tailscale route.
const dispatcher = new Agent({
  connect({ hostname, protocol, port }, done) {
    if (protocol !== "http:" || (port && port !== "80")) {
      done(new Error("Unexpected private service port"), null);
      return;
    }
    const dial = request({
      socketPath: "/var/run/tailscale/tailscaled.sock",
      method: "POST",
      path: "/localapi/v0/dial",
      agent: false,
      headers: {
        Host: "local-tailscaled.sock",
        Connection: "upgrade",
        Upgrade: "ts-dial",
        "Dial-Host": hostname,
        "Dial-Port": "80",
        "Dial-Network": "tcp",
      },
    });
    dial.setTimeout(10000, () =>
      dial.destroy(new Error("Tailnet dial timed out")),
    );
    dial.once("upgrade", (res, socket, head) => {
      if (res.statusCode !== 101 || res.headers.upgrade !== "ts-dial") {
        socket.destroy();
        done(new Error("Expected a tailnet tunnel"), null);
        return;
      }
      socket.setTimeout(0);
      if (head.length) socket.unshift(head);
      done(null, socket);
    });
    dial.once("response", (res) => {
      res.resume();
      done(new Error("No private service route"), null);
    });
    dial.once("error", (error) => done(error, null));
    dial.end();
  },
});

// The Langfuse relay is a different service from inference and from generic OTLP.
// Accept only its origin, never a caller-supplied request path or headers.
export async function postObservations(
  origin: string,
  body: Uint8Array<ArrayBuffer>,
) {
  if (
    !/^http:\/\/otel\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/.test(
      origin,
    ) ||
    origin.trim() !== origin
  )
    throw new Error("Expected the private observation service origin");
  const transport: RequestInit & { dispatcher: Agent } = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-langfuse-sdk-name": "javascript",
    },
    body,
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    dispatcher,
  };
  return fetch(origin + "/langfuse/api/public/otel/v1/traces", transport);
}

export function gatewayOrigin() {
  const origin = process.env.QUANTILE_AI_GATEWAY_ENDPOINT;
  if (!origin) return undefined;
  if (
    !/^http:\/\/ai-gateway\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/.test(
      origin,
    )
  )
    throw new Error("Expected the private AI Gateway service origin");
  return origin;
}

export const gatewayFetch: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const origin = gatewayOrigin();
  if (
    !origin ||
    req.url !== origin + "/openai/v1/responses" ||
    req.method !== "POST"
  )
    throw new Error("Unexpected private inference request");
  const headers = new Headers();
  for (const key of [
    "content-type",
    "accept",
    "langfuse-user-id",
    "langfuse-session-id",
    "langfuse-metadata",
  ]) {
    const value = req.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  const transport: RequestInit & { dispatcher: Agent } = {
    headers,
    redirect: "error",
    dispatcher,
  };
  return fetch(req, transport);
};

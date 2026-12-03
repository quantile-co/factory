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

export function gatewayOrigin() {
  const origin = process.env.QUANTILE_AI_GATEWAY_ENDPOINT;
  if (origin === undefined || origin === "") return undefined;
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
    origin === undefined ||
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
  const mode = process.env.QUANTILE_AI_GATEWAY_AUTH;
  if (mode === "user") {
    const key = process.env.LANGFUSE_GATEWAY_KEY?.trim();
    if (key === undefined || key === "" || key === "tailnet")
      throw new Error("LANGFUSE_GATEWAY_KEY required for user-key forwarding");
    headers.set("x-quantile-gateway-auth", "user");
    headers.set("authorization", `Bearer ${key}`);
  } else if (mode !== undefined && mode !== "shared") {
    throw new Error("Expected QUANTILE_AI_GATEWAY_AUTH=user or shared");
  }
  const transport: RequestInit & { dispatcher: Agent } = {
    headers,
    redirect: "error",
    dispatcher,
  };
  return fetch(req, transport);
};

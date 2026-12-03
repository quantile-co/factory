import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  discoverAndLoadExtensions,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerLatest } from "./latest.ts";
import { registerTracingStatus } from "./tracing-status.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "factory-trace-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", dir);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("LANGFUSE_BASE_URL", undefined);
  vi.stubEnv("LANGFUSE_HOST", undefined);
  vi.stubEnv("LANGFUSE_TRACING_ENABLED", undefined);
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", undefined);
  vi.stubEnv("LANGFUSE_SECRET_KEY", undefined);
  for (const name of [
    "LANGFUSE_USER_ID",
    "LANGFUSE_RELEASE",
    "LANGFUSE_TRACING_ENVIRONMENT",
    "LANGFUSE_PI_PARENT_TRACE_ID",
    "LANGFUSE_PI_PARENT_SPAN_ID",
    "LANGFUSE_PI_PARENT_SESSION_ID",
    "LANGFUSE_PI_PARENT_DEPTH",
  ])
    vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const { extensions, errors } = await discoverAndLoadExtensions(
    [
      fileURLToPath(
        import.meta.resolve("@langfuse/pi-observability-plugin/src/index.ts"),
      ),
    ],
    dir,
    dir,
  );
  expect(errors).toEqual([]);
  expect(extensions).toHaveLength(1);
  type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
  const on = vi.fn<(name: string, handler: Handler) => void>();
  const api = {
    on,
    registerVirtualModel: vi.fn(),
  } as unknown as ExtensionAPI;
  registerLatest(api);
  registerTracingStatus(api);
  const statuses = new Map([["mast", "MAST"]]);
  const ctx = {
    cwd: dir,
    sessionManager: { getSessionId: () => "fixture", getEntries: () => [] },
    model: { id: "fixture", provider: "langfuse-openai" },
    hasUI: true,
    ui: {
      setStatus(key: string, text?: string) {
        if (text === undefined) statuses.delete(key);
        else statuses.set(key, text);
      },
    },
  };
  return {
    statuses,
    ctx,
    emit: async (name: string, event: object = {}) => {
      for (const run of extensions[0].handlers.get(name) ?? [])
        await run(event, ctx);
      for (const [type, run] of on.mock.calls)
        if (type === name) await run(event, ctx as unknown as ExtensionContext);
    },
  };
}

it("loads Factory after the stock badge writer in both native settings", () => {
  for (const path of [
    "../../../etc/pi/settings.json",
    "../../../.pi/settings.json",
  ]) {
    const { packages } = JSON.parse(
      readFileSync(new URL(path, import.meta.url), "utf8"),
    );
    const stock = packages.indexOf(
      "npm:@langfuse/pi-observability-plugin@0.1.2",
    );
    expect(stock).toBeGreaterThanOrEqual(0);
    expect(stock).toBeLessThan(
      packages.findIndex((p: { source?: string }) =>
        p.source?.endsWith("/@quantile-co/factory-pi"),
      ),
    );
  }
});

it.each([
  ["http://otel.fixture.ts.net/langfuse/", undefined, "Tracing: Quantile"],
  ["https://custom.invalid", undefined, "Tracing: Langfuse"],
  ["http://otel.fixture.ts.net/langfuse", " FALSE ", undefined],
] as const)(
  "selects tracing independently of every model route (%s, %s)",
  async (baseUrl, enabled, tracing) => {
    writeFileSync(
      join(dir, "langfuse.json"),
      JSON.stringify({ publicKey: "fixture", secretKey: "fixture", baseUrl }),
    );
    vi.stubEnv("LANGFUSE_TRACING_ENABLED", enabled);
    const { statuses, ctx, emit } = await setup();
    try {
      await emit("session_start");
      for (const [provider, gateway] of [
        ["quantile-openai", "Gateway: Quantile"],
        ["langfuse-openai", "Gateway: Langfuse"],
        ["openai-codex", undefined],
      ] as const) {
        ctx.model.provider = provider;
        await emit("model_select", { model: ctx.model, source: "restore" });
        expect(Object.fromEntries(statuses)).toEqual({
          mast: "MAST",
          ...(gateway && { "factory-gateway": gateway }),
          ...(tracing && { langfuse: tracing }),
        });
      }
    } finally {
      await emit("session_shutdown");
    }
  },
);

it("does not treat a Gateway user key as trace configuration", async () => {
  vi.stubEnv("LANGFUSE_GATEWAY_KEY", "fixture");
  const { statuses, emit } = await setup();
  await emit("session_start");
  expect(statuses.has("langfuse")).toBe(false);
  await emit("session_shutdown");
});

it("clears an enabled configuration error on reload without changing the model", async () => {
  vi.stubEnv("LANGFUSE_TRACING_ENABLED", "true");
  const old = await setup();
  await old.emit("session_start");
  expect(old.statuses.get("langfuse")).toBe("Tracing: error");
  await old.emit("session_shutdown", { reason: "reload" });
  vi.stubEnv("LANGFUSE_BASE_URL", "http://otel.fixture.ts.net/langfuse");
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "fixture");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "fixture");
  const next = await setup();
  try {
    await next.emit("session_start");
    expect(next.statuses.get("langfuse")).toBe("Tracing: Quantile");
    expect(next.statuses.get("factory-gateway")).toBe("Gateway: Langfuse");
  } finally {
    await next.emit("session_shutdown");
  }
});

it("reports a rejected stock export, ignores unrelated successes, and recovers on the same route", async () => {
  let code = 403;
  let exports = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/project/api/public/otel/v1/traces") exports++;
    res.writeHead(code, { "content-type": "application/json" }).end("{}");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("LANGFUSE_BASE_URL", `${origin}/project`);
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "fixture");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "fixture");
  const { statuses, emit } = await setup();
  try {
    await emit("session_start");
    await emit("before_agent_start", { prompt: "fixture" });
    await emit("agent_settled");
    expect(exports).toBe(1);
    expect(statuses.get("langfuse")).toBe("Tracing: error");
    expect(statuses.get("factory-gateway")).toBe("Gateway: Langfuse");
    code = 200;
    const req = request(
      `${origin}/another/api/public/otel/v1/traces`,
      { method: "POST", headers: { "x-langfuse-sdk-name": "javascript" } },
      (res) => res.resume(),
    );
    req.end();
    await once(req, "close");
    expect(statuses.get("langfuse")).toBe("Tracing: error");
    await emit("before_agent_start", { prompt: "fixture" });
    await emit("agent_settled");
    expect(exports).toBe(2);
    expect(Object.fromEntries(statuses)).toEqual({
      mast: "MAST",
      "factory-gateway": "Gateway: Langfuse",
      langfuse: "Tracing: Langfuse",
    });
  } finally {
    await emit("session_shutdown", { reason: "quit" });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

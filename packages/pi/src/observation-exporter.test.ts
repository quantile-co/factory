import { SessionManager } from "@earendil-works/pi-coding-agent";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { ROOT_CONTEXT, trace } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it, vi } from "vitest";
import { privateObservationExporter } from "./observation-exporter.ts";
import { postObservations } from "./private-fetch.ts";

const origin = "http://otel.test.ts.net";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("sends the existing Langfuse span's session, trace and parent unchanged without caller keys", async () => {
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", undefined);
  vi.stubEnv("LANGFUSE_SECRET_KEY", undefined);
  const send = vi.fn<typeof fetch>(async () => new Response("{}"));
  vi.stubGlobal("fetch", send);
  const provider = new NodeTracerProvider({
    spanProcessors: [
      new LangfuseSpanProcessor({
        exporter: privateObservationExporter(origin),
        baseUrl: origin + "/langfuse",
      }),
    ],
  });
  const session = SessionManager.inMemory().getSessionId();
  const parent = {
    traceId: "1".repeat(32),
    spanId: "2".repeat(16),
    traceFlags: 1,
    isRemote: true,
  };
  const span = provider.getTracer("langfuse-sdk").startSpan(
    "Conversational Turn",
    {
      attributes: {
        "langfuse.observation.type": "span",
        "session.id": session,
      },
    },
    trace.setSpanContext(ROOT_CONTEXT, parent),
  );
  span.end();
  await provider.shutdown();
  expect(send).toHaveBeenCalledOnce();
  const [url, request] = send.mock.calls[0] ?? [];
  expect(url).toBe(origin + "/langfuse/api/public/otel/v1/traces");
  expect(request).toMatchObject({
    method: "POST",
    redirect: "error",
    dispatcher: expect.anything(),
  });
  expect([...new Headers(request?.headers).keys()].sort()).toEqual([
    "content-type",
    "x-langfuse-sdk-name",
  ]);
  const wire = JSON.parse(await new Response(request?.body).text());
  const [actual] = wire.resourceSpans[0].scopeSpans[0].spans;
  expect(actual.traceId).toBe(parent.traceId);
  expect(actual.parentSpanId).toBe(parent.spanId);
  expect(actual.spanId).toBe(span.spanContext().spanId);
  expect(actual.attributes).toContainEqual({
    key: "session.id",
    value: { stringValue: session },
  });
});

it("rejects other destinations before attempting transport", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  for (const invalid of [
    "",
    "https://example.org",
    origin + ":81",
    origin + "/otel",
    origin + "@example.org",
    "http://ai-gateway.test.ts.net",
  ]) {
    await expect(postObservations(invalid, new Uint8Array())).rejects.toThrow(
      "private observation service origin",
    );
  }
  expect(send).not.toHaveBeenCalled();
});

it("reports relay rejections without retrying or returning response data", async () => {
  const send = vi.fn(
    async () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://example.org" },
      }),
  );
  vi.stubGlobal("fetch", send);
  const exporter = privateObservationExporter(origin);
  const result = vi.fn();
  exporter.export([], result);
  await exporter.shutdown();
  expect(send).toHaveBeenCalledOnce();
  expect(result).toHaveBeenCalledExactlyOnceWith({
    code: 1,
    error: new Error("Private observation export failed"),
  });
});

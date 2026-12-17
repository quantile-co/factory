import { ProxyTracerProvider, trace } from "@opentelemetry/api";
import {
  SimpleSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { OTLPHttpJsonTraceExporter, registerOTel } from "@vercel/otel";

// Next can load this module more than once per process; one registration
// shared on globalThis keeps a second provider from replacing the first.
const state = globalThis as typeof globalThis & {
  __factoryTracingRegistration?: Promise<void>;
};

// Next and @vercel/otel put request and fetch URLs here, and fetch span names
// end with the URL. Query strings and fragments can carry tokens, so they go;
// the origin and path stay for debugging.
const urlAttributes = ["http.target", "http.url", "http.referer"];
const withoutQuery = (value: string) => value.split(/[?#]/, 1)[0];

const stripQueries: SpanProcessor = {
  onStart() {},
  // Runs before any processor's onEnd, while the span still accepts changes.
  onEnding(span) {
    span.updateName(withoutQuery(span.name));
    for (const key of urlAttributes) {
      const value = span.attributes[key];
      if (typeof value === "string")
        span.setAttribute(key, withoutQuery(value));
    }
  },
  onEnd() {},
  forceFlush: async () => {},
  shutdown: async () => {},
};

export async function registerTracing(endpoint: string): Promise<void> {
  state.__factoryTracingRegistration ??= (async () => {
    try {
      const url = new URL(endpoint);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new Error("Invalid trace endpoint");
      const env = process.env;
      // OTel's comma-separated key=value list with URL-encoded values, such as
      // authorization=Bearer%20<the factory app's ClickStack ingestion key>. A
      // malformed list throws and leaves tracing off.
      const headers = new Headers(
        (env.OTEL_EXPORTER_OTLP_TRACES_HEADERS ?? "").split(",").map((pair) => {
          const at = pair.indexOf("=");
          if (at <= 0) throw new Error("Invalid exporter headers");
          return [
            pair.slice(0, at).trim(),
            decodeURIComponent(pair.slice(at + 1).trim()),
          ];
        }),
      );
      if ((headers.get("authorization") ?? "") === "")
        throw new Error("Missing exporter authentication");
      // The pinned OTel 1.x API exposes its unregistered proxy. Do not let the
      // framework install instrumentation over another integration's provider.
      const provider = trace.getTracerProvider();
      if (
        !(provider instanceof ProxyTracerProvider) ||
        provider.getDelegateTracer("next")
      )
        throw new Error("A tracing provider is already registered");
      // Start exporting on span end; a Vercel function can suspend after its
      // response, before a batch timer runs. @vercel/otel flushes in waitUntil.
      // An explicit exporter also keeps Vercel's own collector from replacing
      // the destination. Delivery remains best-effort, not guaranteed.
      const processor = new SimpleSpanProcessor(
        new OTLPHttpJsonTraceExporter({
          url: url.href,
          timeoutMillis: 5000,
          headers: Object.fromEntries(headers),
        }),
      );
      env.NEXT_OTEL_VERBOSE ??= "1";
      registerOTel({
        // Every application shares the ClickStack service; OTEL_SERVICE_NAME
        // overrides this name.
        serviceName: "factory",
        spanProcessors: [stripQueries, processor],
        // Next already instruments fetch; retain its native spans rather than
        // installing a second fetch wrapper or an ambient/default exporter.
        // No request headers become attributes.
        instrumentations: [],
        propagators: ["tracecontext", "baggage"],
      });
      const flush = async () => {
        try {
          await processor.forceFlush();
        } catch {
          console.error("OTel trace flush failed.");
        }
      };
      for (const event of ["SIGINT", "SIGTERM", "beforeExit"] as const)
        process.once(event, () => void flush());
    } catch {
      // Fail open without exposing credentials or raw transport diagnostics.
      console.error("OTel tracing initialization unavailable.");
    }
  })();
  await state.__factoryTracingRegistration;
}

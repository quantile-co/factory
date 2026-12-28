// A trace collector for tests: it registers tracing against a fake OTLP
// endpoint, records what the exporter sends there, and opens the spans Next
// would, so a test can read every exported span.
import { context, propagation, SpanKind, trace } from "@opentelemetry/api";
import { registerTracing } from "../adapters/tracing.ts";

const endpoint = "https://ingest.example.test/v1/traces";
const events = ["SIGINT", "SIGTERM", "beforeExit"] as const;

/** The key the exporter authenticates with; it must never reach a span. */
const ingestionKey = "secret-ingestion-key";

interface ExportedSpans {
  readonly resourceSpans: readonly {
    readonly scopeSpans: readonly {
      readonly spans: readonly { readonly name: string }[];
    }[];
  }[];
}

export interface FakeTraceCollector {
  /** Every exported span's name, in the order the spans ended. */
  readonly names: () => string[];
  /** Everything exported so far, as lower-case JSON text. */
  readonly text: () => string;
  /** Whether every export went to the endpoint with the ingestion key. */
  readonly authenticated: () => boolean;
  /** Stop tracing and give `fetch` and the process back as they were. */
  readonly stop: () => Promise<void>;
}

/** Start exporting spans to a collector that only records them. */
export async function startTraceCollector(): Promise<FakeTraceCollector> {
  const original = globalThis.fetch;
  const listeners = new Map(
    events.map((event) => [event, process.listeners(event)]),
  );
  const bodies: string[] = [];
  let authenticated = true;
  // Intercept the exporter's fetch; no network connection opens.
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    authenticated &&=
      url === endpoint &&
      new Headers(init?.headers).get("authorization") ===
        `Bearer ${ingestionKey}`;
    bodies.push(typeof init?.body === "string" ? init.body : "");
    return Response.json({});
  };
  await registerTracing({
    endpoint,
    headers: `authorization=Bearer%20${ingestionKey}`,
  });
  return {
    names: () =>
      bodies.flatMap((body) =>
        // The OTLP JSON the exporter writes.
        (JSON.parse(body) as ExportedSpans).resourceSpans.flatMap((group) =>
          group.scopeSpans.flatMap((scope) =>
            scope.spans.map(({ name }) => name),
          ),
        ),
      ),
    text: () => bodies.join("\n").toLowerCase(),
    authenticated: () => authenticated,
    stop: async () => {
      trace.disable();
      context.disable();
      propagation.disable();
      for (const event of events)
        for (const listener of process.listeners(event))
          if (listeners.get(event)?.includes(listener) !== true)
            process.removeListener(event, listener);
      Reflect.deleteProperty(globalThis, "__factoryTracingRegistration");
      globalThis.fetch = original;
      await Promise.resolve();
    },
  };
}

/**
 * `request`, with each call traced as Next's patched fetch does: a client
 * span named for the full URL, with the URL as an attribute.
 */
export function tracedFetch(request: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const method = init?.method ?? "GET";
    return trace.getTracer("next.js").startActiveSpan(
      `fetch ${method} ${url}`,
      {
        kind: SpanKind.CLIENT,
        attributes: { "http.url": url, "http.method": method },
      },
      async (span) => {
        span.end();
        return request(input, init);
      },
    );
  };
}

/** Call a route inside the server span Next opens for each request. */
export async function serve(
  request: Request,
  route: () => Promise<Response>,
): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  return trace.getTracer("next.js").startActiveSpan(
    request.method,
    {
      kind: SpanKind.SERVER,
      attributes: {
        "http.method": request.method,
        "http.target": `${pathname}${search}`,
        "http.route": pathname,
      },
    },
    async (span) => {
      const response = await route();
      span.updateName(`${request.method} ${pathname}${search}`);
      span.end();
      return response;
    },
  );
}

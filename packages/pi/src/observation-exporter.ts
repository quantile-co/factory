import { ExportResultCode } from "@opentelemetry/core";
import { JsonTraceSerializer } from "@opentelemetry/otlp-transformer";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import { postObservations } from "./private-fetch.ts";

// A transport for LangfuseSpanProcessor({ exporter }), not another processor.
// The input spans already have Pi's session attributes and trace/parent IDs.
export function privateObservationExporter(origin: string): SpanExporter {
  let closed = false;
  const pending = new Set<Promise<void>>();
  async function send(spans: ReadableSpan[]) {
    const body = JsonTraceSerializer.serializeRequest(spans);
    // The SDK's default 64 MiB limit does not apply to injected exporters.
    if (!body || body.byteLength > 64 * 1024 * 1024)
      throw new Error("Invalid observation batch size");
    const response = await postObservations(
      origin,
      body.buffer instanceof ArrayBuffer
        ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        : new Uint8Array(body),
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Private observation export rejected");
    }
    const reply = await response.text();
    if (
      reply &&
      Number(JSON.parse(reply).partialSuccess?.rejectedSpans ?? 0) !== 0
    )
      throw new Error("Private observation batch partially rejected");
  }
  return {
    export(spans, done) {
      if (closed) {
        done({
          code: ExportResultCode.FAILED,
          error: new Error("Observation exporter closed"),
        });
        return;
      }
      const batch = send(spans).then(
        () => done({ code: ExportResultCode.SUCCESS }),
        // Neither a provider response nor a URL belongs in the SDK diagnostic log.
        () =>
          done({
            code: ExportResultCode.FAILED,
            error: new Error("Private observation export failed"),
          }),
      );
      pending.add(batch);
      void batch.finally(() => pending.delete(batch));
    },
    async shutdown() {
      closed = true;
      await Promise.all(pending);
    },
  };
}

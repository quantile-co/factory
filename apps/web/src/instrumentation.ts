export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
    if (endpoint === undefined || endpoint === "") return;
    const { registerTracing } = await import("./server/tracing.ts");
    await registerTracing(endpoint);
  }
}

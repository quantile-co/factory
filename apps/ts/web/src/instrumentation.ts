import {
  traceEverySpan,
  tracingEnv,
} from "@quantile-co/factory-config/adapters/web-env.ts";
import { registerTracing } from "@quantile-co/factory-telemetry/adapters/tracing.ts";

// Next.js runs this once, when the server starts.
export async function register(): Promise<void> {
  const tracing = tracingEnv();
  if (tracing === undefined) return;
  traceEverySpan();
  await registerTracing(tracing);
}

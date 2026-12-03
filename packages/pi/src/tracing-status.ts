import { channel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import type { ClientRequest, IncomingMessage } from "node:http";
import { join } from "node:path";
import {
  type ExtensionAPI,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";

// Match the pinned plugin's startup snapshot (env overrides langfuse.json per
// field). Keep only the selected destination, never project keys or bodies.
function tracingSelection():
  | { route: "Langfuse" | "Quantile"; endpoint: URL }
  | { route: "error"; endpoint?: never }
  | undefined {
  const enabled = process.env.LANGFUSE_TRACING_ENABLED?.trim().toLowerCase();
  if (enabled === "false") return;
  let file: Record<string, unknown> = {};
  try {
    file =
      JSON.parse(readFileSync(join(getAgentDir(), "langfuse.json"), "utf8")) ??
      {};
  } catch {
    // Optional, as in the stock plugin.
  }
  const field = (key: string) => {
    const value = file[key];
    return typeof value === "string" ? value.trim() : "";
  };
  if (
    !((process.env.LANGFUSE_PUBLIC_KEY?.trim() ?? "") || field("publicKey")) ||
    !((process.env.LANGFUSE_SECRET_KEY?.trim() ?? "") || field("secretKey"))
  )
    return enabled === "true" ? { route: "error" } : undefined;
  const base =
    (process.env.LANGFUSE_BASE_URL?.trim() ?? "") ||
    (process.env.LANGFUSE_HOST?.trim() ?? "") ||
    field("baseUrl") ||
    "https://cloud.langfuse.com";
  try {
    const prefix = base.replace(/\/$/, "");
    const url = new URL(prefix);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return { route: "error" };
    const managed =
      /^http:\/\/otel\.[a-z0-9-]+\.ts\.net$/.test(url.origin) &&
      url.pathname === "/langfuse";
    return {
      route: managed ? "Quantile" : "Langfuse",
      endpoint: new URL(`${prefix}/api/public/otel/v1/traces`),
    };
  } catch {
    return { route: "error" };
  }
}

// The stock SDK's OTLP exporter uses node:http(s). Observe only its actual
// trace POST to this destination; don't send a probe, intercept transport,
// read authentication headers, or take the plugin's flush badge as success.
function watchExports(url: URL, outcome: (failed: boolean) => void) {
  const response = channel("http.client.response.finish");
  const error = channel("http.client.request.error");
  const matches = (request: ClientRequest) =>
    request.method === "POST" &&
    request.protocol === url.protocol &&
    request.getHeader("host") === url.host &&
    request.path === url.pathname &&
    request.getHeader("x-langfuse-sdk-name") === "javascript";
  const onResponse = (message: unknown) => {
    const { request, response } = message as {
      request: ClientRequest;
      response: IncomingMessage;
    };
    if (matches(request) && response.statusCode !== undefined)
      outcome(response.statusCode < 200 || response.statusCode >= 300);
  };
  const onError = (message: unknown) => {
    if (matches((message as { request: ClientRequest }).request)) outcome(true);
  };
  response.subscribe(onResponse);
  error.subscribe(onError);
  return () => {
    response.unsubscribe(onResponse);
    error.unsubscribe(onError);
  };
}

export function registerTracingStatus(api: ExtensionAPI) {
  const selected = tracingSelection();
  let failed = false;
  let stop: (() => void) | undefined;
  const status = () =>
    selected ? `Tracing: ${failed ? "error" : selected.route}` : undefined;
  // Native settings load Factory after the stock plugin. Use the *same* key
  // on both events where 0.1.2 writes it; other extensions own their own keys.
  api.on("session_start", (_event, ctx) => {
    stop?.();
    failed = false;
    if (!ctx.hasUI) return;
    ctx.ui.setStatus("langfuse", status());
    if (selected?.endpoint)
      stop = watchExports(selected.endpoint, (failure) => {
        if (failed === failure) return;
        failed = failure;
        ctx.ui.setStatus("langfuse", status());
      });
  });
  api.on("agent_settled", (_event, ctx) => {
    if (ctx.hasUI) ctx.ui.setStatus("langfuse", status());
  });
  api.on("session_shutdown", () => {
    stop?.();
    stop = undefined;
  });
}

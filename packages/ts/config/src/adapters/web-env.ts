// The factory app's variables, checked with Zod. Worker never loads this
// file: jobs that hold the repository's OIDC token load no third-party
// package.
import { z } from "zod";

const githubApp = z.object({
  QUANTILE_FACTORY_GITHUB_APP_ID: z.string().min(1),
  /** The quantile-factory app's PEM private key. */
  QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY: z.string().min(1),
});

const webhook = githubApp.extend({
  QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET: z.string().min(1),
});

const tracing = z.object({
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.string().min(1),
  OTEL_EXPORTER_OTLP_TRACES_HEADERS: z.string().default(""),
});

/** The quantile-factory GitHub App's credentials. */
export interface GitHubAppEnv {
  readonly appId: string;
  readonly privateKey: string;
}

/** The App's credentials and the secret GitHub signs its webhooks with. */
export interface WebhookEnv extends GitHubAppEnv {
  readonly webhookSecret: string;
}

/** Where traces go, and the exporter's headers as OTel's key=value list. */
export interface TracingEnv {
  readonly endpoint: string;
  readonly headers: string;
}

/** The App's credentials; undefined when the app is not configured. */
export function githubAppEnv(
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): GitHubAppEnv | undefined {
  const { data } = githubApp.safeParse(environment);
  return data === undefined
    ? undefined
    : {
        appId: data.QUANTILE_FACTORY_GITHUB_APP_ID,
        privateKey: data.QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY,
      };
}

/** What the webhook needs; undefined when the app is not configured. */
export function webhookEnv(
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): WebhookEnv | undefined {
  const { data } = webhook.safeParse(environment);
  return data === undefined
    ? undefined
    : {
        appId: data.QUANTILE_FACTORY_GITHUB_APP_ID,
        privateKey: data.QUANTILE_FACTORY_GITHUB_APP_PRIVATE_KEY,
        webhookSecret: data.QUANTILE_FACTORY_GITHUB_WEBHOOK_SECRET,
      };
}

/**
 * The trace exporter's settings; undefined when tracing is off or this is not
 * Next's Node.js runtime, the only one the exporter runs in.
 */
export function tracingEnv(
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): TracingEnv | undefined {
  if (environment.NEXT_RUNTIME !== "nodejs") return undefined;
  const { data } = tracing.safeParse(environment);
  return data === undefined
    ? undefined
    : {
        endpoint: data.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
        headers: data.OTEL_EXPORTER_OTLP_TRACES_HEADERS,
      };
}

/** Asks Next for every span it can record, unless the deployment chose. */
export function traceEverySpan(
  environment: NodeJS.ProcessEnv = process.env,
): void {
  environment.NEXT_OTEL_VERBOSE ??= "1";
}

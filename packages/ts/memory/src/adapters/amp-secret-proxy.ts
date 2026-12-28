// The orb's secret proxy, as the `amp` command reports it. A workspace
// secret proxy swaps the Langfuse project key into the authorization header
// of requests to Langfuse, so the plugin sends only the proxy's placeholder
// and the key never enters the orb.
import type { PluginAPI } from "@ampcode/plugin";
import { langfuseHost } from "./langfuse-trace-store.ts";

/** The part of Amp's plugin API that runs the `amp` command. */
type Shell = Pick<PluginAPI, "$">;

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isLangfuse = (item: unknown): item is Readonly<Record<string, unknown>> =>
  isRecord(item) && item.domain === langfuseHost;

/** The Bearer placeholder, or undefined when this orb has no Langfuse secret proxy. */
export async function proxied(amp: Shell): Promise<string | undefined> {
  const listed = await amp.$`amp secrets proxy list --json`;
  if (listed.exitCode !== 0) return undefined;
  const secrets: unknown = JSON.parse(listed.stdout);
  const listedSecrets: readonly unknown[] = Array.isArray(secrets)
    ? secrets
    : [];
  const secret = listedSecrets
    .filter(isLangfuse)
    .find((item) => item.header === "authorization");
  return typeof secret?.replacement === "string"
    ? `Bearer ${secret.replacement}`
    : undefined;
}

/** Whether the orb routes requests to Langfuse through the secret proxy yet. */
async function isRouted(amp: Shell): Promise<boolean> {
  try {
    const listed = await amp.$`amp secrets proxy routing list --json`;
    const body: unknown =
      listed.exitCode === 0 ? JSON.parse(listed.stdout) : undefined;
    const domains: readonly unknown[] =
      isRecord(body) && Array.isArray(body.domains) ? body.domains : [];
    return domains.filter(isLangfuse).some((item) => item.routing === "routed");
  } catch {
    // An unreadable listing counts as not routed yet.
    return false;
  }
}

/**
 * Waits up to 20 seconds for the orb to route Langfuse through the secret
 * proxy. Amp starts plugins a few seconds before it routes secret domains,
 * and a request sent before then reaches Langfuse with the placeholder and
 * leaves this process bypassing the proxy for about 40 seconds more. Past
 * the deadline the plugin tries anyway, so a failure shows its notice.
 */
export async function routed(amp: Shell): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await isRouted(amp)) return;
    await sleep(500);
  }
}

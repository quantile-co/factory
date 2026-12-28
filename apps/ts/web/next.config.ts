import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const workspace = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const nextConfig = {
  // Workspace guidance stays in the root AGENTS.md.
  agentRules: false,
  outputFileTracingRoot: workspace,
  // Build packs the standalone server into Web's image for Push > ghcr.
  // Vercel builds with its own adapter, which standalone output breaks.
  ...(process.env.VERCEL === "1" ? {} : { output: "standalone" as const }),
  // The domain packages ship TypeScript, so Next.js compiles them. There is
  // no build step in between. These are the ones the routes load.
  transpilePackages: [
    "@quantile-co/factory-check",
    "@quantile-co/factory-config",
    "@quantile-co/factory-github",
    "@quantile-co/factory-telemetry",
    "@quantile-co/factory-utils",
  ],
  turbopack: { root: workspace },
} satisfies NextConfig;

export default nextConfig;

import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const workspace = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const nextConfig = {
  // Workspace guidance stays in the root AGENTS.md.
  agentRules: false,
  outputFileTracingRoot: workspace,
  // dist.ts packs a self-contained server for npm; Vercel builds without it.
  ...(process.env.QUANTILE_FACTORY_WEB_STANDALONE === "1"
    ? { output: "standalone" as const }
    : {}),
  turbopack: { root: workspace },
} satisfies NextConfig;

export default nextConfig;

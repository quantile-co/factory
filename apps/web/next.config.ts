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
  turbopack: { root: workspace },
} satisfies NextConfig;

export default nextConfig;

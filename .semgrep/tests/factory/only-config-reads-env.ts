/// <reference types="node" />
// Semgrep regression fixtures for only-config-reads-env.

// ruleid: only-config-reads-env
export const token = process.env.GH_TOKEN;

// ruleid: only-config-reads-env
export const environment = { ...process.env };

// ok: only-config-reads-env
export function tokenFrom(env: Readonly<NodeJS.ProcessEnv>): string {
  return env.GH_TOKEN ?? "";
}

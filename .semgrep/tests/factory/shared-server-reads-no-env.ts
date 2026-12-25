/// <reference types="node" />
// Semgrep regression fixtures for shared-server-reads-no-env.

// ruleid: shared-server-reads-no-env
export const token = process.env.GH_TOKEN;

// ruleid: shared-server-reads-no-env
export const environment = { ...process.env };

// ok: shared-server-reads-no-env
export function tokenFrom(env: Readonly<NodeJS.ProcessEnv>): string {
  return env.GH_TOKEN ?? "";
}

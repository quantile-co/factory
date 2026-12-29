// Which E2E tools a repository has set up, from the files in its root.
// A repository sets a tool up by adding the file; Factory seeds none of them
// into a repository that has not asked.
import { existsSync, globSync } from "node:fs";
import { join } from "node:path";
import type { E2eTool } from "../types/selection.ts";

/**
 * Playwright has its own config file. Bombadil and Schemathesis are each a
 * project of vitest.e2e.config.ts, which makes one for a tool that has a
 * folder of its own in an app's tests: `apps/ts/<app>/tests/<tool>/`.
 * `root` is the root of the repository.
 */
export function findE2eTools(root: string): readonly E2eTool[] {
  const startedByVitest = (tool: E2eTool): boolean =>
    existsSync(join(root, "vitest.e2e.config.ts")) &&
    globSync(`apps/ts/*/tests/${tool}`, { cwd: root }).length > 0;
  return [
    ...(startedByVitest("bombadil") ? (["bombadil"] as const) : []),
    ...(startedByVitest("schemathesis") ? (["schemathesis"] as const) : []),
    ...(existsSync(join(root, "playwright.config.ts"))
      ? (["playwright"] as const)
      : []),
  ];
}

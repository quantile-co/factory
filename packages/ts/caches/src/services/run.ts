// During a job that runs repository code: attach the caches, run the
// command, and on main report what it built and used. These jobs hold no
// OIDC token, so they sign nothing: they leave one unsigned file and pass
// its SHA-256 to their Sign job.
import type { Runner } from "@quantile-co/factory-runner/services/runner.ts";
import type { Report } from "../types/manifest.ts";
import type { Cache } from "./cache.ts";

export interface RunDeps {
  readonly runner: Runner;
  /** The job's caches, in the order their hooks wrap the command. */
  readonly caches: readonly Cache[];
  /**
   * On main: pack `report` and what the caches collected into the run's
   * unsigned file and return its SHA-256. Undefined on a branch, which
   * leaves nothing.
   */
  readonly leave?: (report: Report) => string;
  readonly log: (message: string) => void;
}

function sentence(parts: readonly string[]): string {
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export async function run<T>(
  { runner, caches, leave, log }: RunDeps,
  job: (env: NodeJS.ProcessEnv) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const result = await runner.run(
    caches.flatMap((cache) => cache.hooks()),
    job,
    signal,
  );
  if (leave === undefined) return result;
  const report: Report = { pnpm: {}, turbo: {} };
  const messages: string[] = [];
  for (const cache of caches) {
    const used = await cache.report(signal);
    Object.assign(report, used.report);
    messages.push(used.message);
  }
  const sha256 = leave(report);
  runner.output("unsigned", sha256);
  log(`Left ${sentence(messages)} for the Sign job (sha256 ${sha256}).`);
  return result;
}

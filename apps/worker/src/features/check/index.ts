// Check's entry point, run from the pinned Factory source. It maps the
// GitHub job to the steps: the GitHub identity, the Namespace runner and the
// job's environment.
//   index.ts             pnpm run check, with the workflow caches
//   index.ts volume nix  check the cache volume's /nix
//   index.ts volume      check the other caches against main's signed list
//   index.ts sign        main's Sign job
import { join } from "node:path";
import {
  githubIdentity,
  runEntryPoint,
  withWork,
} from "../../adapters/github.ts";
import { namespace } from "../../adapters/namespace.ts";
import { checkNix } from "../../cache/nix.ts";
import { sign } from "../../steps/sign.ts";
import { runTask, withNixCache } from "../../steps/task.ts";
import { checkVolume } from "../../steps/volume.ts";

export async function main(
  args: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const env = process.env;
  const runner = (work: string) => namespace(env, work, githubIdentity(env));
  const command = args.join(" ");
  if (command === "volume nix")
    console.log(
      checkNix(
        "/",
        join(env.RUNNER_TEMP ?? "", "nix-static"),
        env.QUANTILE_FACTORY_TRUSTED_KEYS ?? "",
      ),
    );
  else if (command === "volume")
    await withWork(env, (work) => checkVolume(runner(work), env));
  else if (command === "sign")
    await withWork(env, async (work) => sign(runner(work), env, work));
  else if (command === "")
    await withNixCache(
      async (environment) => runTask("check", environment, signal),
      runner,
      env,
      signal,
    );
  else throw new Error("Usage: index.ts [volume [nix] | sign]");
}

if (import.meta.main)
  await runEntryPoint(async (signal) => main(process.argv.slice(2), signal));

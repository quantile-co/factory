// Check's jobs, which the workflow runs through Worker's index.ts:
//   check             pnpm run check, with the workflow caches
//   check volume nix  check the cache volume's /nix
//   check volume      check the other caches against main's signed manifest
//   check sign        main's Sign job
import type { Context } from "../../types.ts";
import { checkCacheVolume, handleCheckJob } from "./handleCheckJob.ts";
import { handleSignJob } from "./handleSignJob.ts";

export async function main(context: Context): Promise<void> {
  const command = context.args.join(" ");
  if (command === "volume nix") checkCacheVolume(context, true);
  else if (command === "volume") checkCacheVolume(context, false);
  else if (command === "sign") await handleSignJob(context);
  else if (command === "") await handleCheckJob(context);
  else throw new Error("Usage: check [volume [nix] | sign]");
}

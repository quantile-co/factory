// Test's jobs, which the workflow runs through Worker's index.ts:
//   test             pnpm run test, with the workflow caches
//   test volume nix  check the cache volume's /nix
//   test volume      check the other caches against main's signed manifest
//   test sign        main's Sign job
import type { Context } from "../../types.ts";
import { checkCacheVolume } from "../check/handleCheckJob.ts";
import { handleSignJob } from "../check/handleSignJob.ts";
import { handleTestJob } from "./handleTestJob.ts";

export async function main(context: Context): Promise<void> {
  const command = context.args.join(" ");
  if (command === "volume nix") checkCacheVolume(context, true);
  else if (command === "volume") checkCacheVolume(context, false);
  else if (command === "sign") await handleSignJob(context);
  else if (command === "") await handleTestJob(context);
  else throw new Error("Usage: test [volume [nix] | sign]");
}

// Renovate's jobs, which the workflow runs through Worker's index.ts:
//   renovate                       Renovate, then Check on each branch and one batch
//   renovate volume nix | volume   the cache volume checks
import type { Context } from "../../types.ts";
import { checkCacheVolume } from "../check/handleCheckJob.ts";
import { handleRenovateJob } from "./handleRenovateJob.ts";

export async function main(context: Context): Promise<void> {
  const command = context.args.join(" ");
  if (command === "volume nix") checkCacheVolume(context, true);
  else if (command === "volume") checkCacheVolume(context, false);
  else if (command === "") await handleRenovateJob(context);
  else throw new Error("Usage: renovate [volume [nix]]");
}

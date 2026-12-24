// Build's jobs, which the workflow runs through Worker's index.ts:
//   build [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]...
//   build volume nix | volume    the cache volume checks
//   build sign                   main's Sign job, and the handoff to Push
//   build push npm|vcr|ghcr      push what Sign handed over
import type { Context } from "../../types.ts";
import { checkCacheVolume } from "../check/handleCheckJob.ts";
import { handleBuildJob } from "./handleBuildJob.ts";
import { handlePushJob } from "./handlePushJob.ts";
import { handleSignJob } from "./handleSignJob.ts";

export async function main(context: Context): Promise<void> {
  const command = context.args.join(" ");
  if (command === "volume nix") checkCacheVolume(context, true);
  else if (command === "volume") checkCacheVolume(context, false);
  else if (command === "sign") await handleSignJob(context);
  else if (command === "push npm") await handlePushJob(context, "npm");
  else if (command === "push vcr") await handlePushJob(context, "vcr");
  else if (command === "push ghcr") await handlePushJob(context, "ghcr");
  else await handleBuildJob(context);
}

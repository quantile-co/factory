// Worker's one entry point, `factory-worker <workflow> [arguments]` once
// compiled into the binary workflows fetch by pinned SHA-256. Like every
// app it only starts things: it reads the arguments, picks one job from a
// domain and runs it. A job reads the workflow's variables itself.
//   check|test [volume [nix] | sign]
//   build [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]...
//   build volume [nix] | sign | push npm|vcr|ghcr
//   renovate [volume [nix]]
//   audit code-quality
import { codeQualityJob } from "@quantile-co/factory-audit/jobs/code-quality-job.ts";
import { buildJob } from "@quantile-co/factory-build/jobs/build-job.ts";
import { pushJob } from "@quantile-co/factory-build/jobs/push-job.ts";
import { signJob as buildSignJob } from "@quantile-co/factory-build/jobs/sign-job.ts";
import { signJob } from "@quantile-co/factory-caches/jobs/sign-job.ts";
import { volumeJob } from "@quantile-co/factory-caches/jobs/volume-job.ts";
import { checkJob } from "@quantile-co/factory-check/jobs/check-job.ts";
import { renovateJob } from "@quantile-co/factory-renovate/jobs/renovate-job.ts";
import { runEntryPoint } from "@quantile-co/factory-runner/adapters/exit-code.ts";
import { testJob } from "@quantile-co/factory-test/jobs/test-job.ts";

const workflows = ["audit", "build", "check", "renovate", "test"];
const registries = ["npm", "vcr", "ghcr"] as const;

const [workflow = "", ...args] = process.argv.slice(2);
const [first, ...rest] = args;
const command = args.join(" ");

await runEntryPoint(async (signal) => {
  if (!workflows.includes(workflow))
    throw new Error(`Usage: factory-worker ${workflows.join("|")} [arguments]`);
  if (workflow === "audit") {
    if (command !== "code-quality")
      throw new Error("Usage: audit code-quality");
    await codeQualityJob();
    return;
  }
  // The volume checks are the same job in every workflow that has caches.
  if (first === "volume") {
    await volumeJob(rest);
    return;
  }
  if (workflow === "build") {
    const registry = registries.find((kind) => command === `push ${kind}`);
    if (registry !== undefined) await pushJob(registry);
    else if (command === "sign") await buildSignJob();
    else await buildJob(args, undefined, signal);
    return;
  }
  if (workflow === "renovate") {
    if (command !== "") throw new Error("Usage: renovate [volume [nix]]");
    await renovateJob();
    return;
  }
  if (command === "sign") await signJob();
  else if (command !== "")
    throw new Error(`Usage: ${workflow} [volume [nix] | sign]`);
  else if (workflow === "check") await checkJob(undefined, signal);
  else await testJob(undefined, signal);
});

// Worker's one entry point, `factory-worker <workflow> [arguments]` once
// compiled into the binary workflows fetch by pinned SHA-256. Like every
// app it only starts things: it reads the arguments, picks one job from a
// domain and runs it. A job reads the workflow's variables itself.
//   check [volume [nix] | sign]
//   test [volume [nix] | sign | mutation]
//   build [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]...
//   build volume [nix] | sign | push npm|vcr|ghcr
//   renovate [volume [nix]]
//   audit code-quality | mutation | volume [nix]
import { codeQualityJob } from "@quantile-co/factory-audit/jobs/code-quality-job.ts";
import { buildJob } from "@quantile-co/factory-build/jobs/build-job.ts";
import { pushJob } from "@quantile-co/factory-build/jobs/push-job.ts";
import { signJob as buildSignJob } from "@quantile-co/factory-build/jobs/sign-job.ts";
import { signJob } from "@quantile-co/factory-caches/jobs/sign-job.ts";
import { volumeJob } from "@quantile-co/factory-caches/jobs/volume-job.ts";
import { checkJob } from "@quantile-co/factory-check/jobs/check-job.ts";
import { renovateJob } from "@quantile-co/factory-renovate/jobs/renovate-job.ts";
import { runEntryPoint } from "@quantile-co/factory-runner/adapters/exit-code.ts";
import { mutationJob } from "@quantile-co/factory-test/jobs/mutation-job.ts";
import { testJob } from "@quantile-co/factory-test/jobs/test-job.ts";

const registries = ["npm", "vcr", "ghcr"] as const;

type Route = (
  command: string,
  args: readonly string[],
  signal: AbortSignal,
) => Promise<void>;

const audit: Route = async (command, _args, signal) => {
  if (command === "code-quality") await codeQualityJob();
  else if (command === "mutation")
    await mutationJob("test:mutation", undefined, signal);
  else throw new Error("Usage: audit code-quality | mutation | volume [nix]");
};

const build: Route = async (command, args, signal) => {
  const registry = registries.find((kind) => command === `push ${kind}`);
  if (registry !== undefined) await pushJob(registry);
  else if (command === "sign") await buildSignJob();
  else await buildJob(args, undefined, signal);
};

const check: Route = async (command, _args, signal) => {
  if (command === "sign") await signJob();
  else if (command === "") await checkJob(undefined, signal);
  else throw new Error("Usage: check [volume [nix] | sign]");
};

const renovate: Route = async (command) => {
  if (command !== "") throw new Error("Usage: renovate [volume [nix]]");
  await renovateJob();
};

const test: Route = async (command, _args, signal) => {
  if (command === "sign") await signJob();
  else if (command === "mutation")
    await mutationJob("test:unit:mutation", undefined, signal);
  else if (command === "") await testJob(undefined, signal);
  else throw new Error("Usage: test [volume [nix] | sign | mutation]");
};

const workflows = new Map<string, Route>([
  ["audit", audit],
  ["build", build],
  ["check", check],
  ["renovate", renovate],
  ["test", test],
]);

const [workflow = "", ...args] = process.argv.slice(2);
const [first, ...rest] = args;

await runEntryPoint(async (signal) => {
  const route = workflows.get(workflow);
  if (route === undefined)
    throw new Error(
      `Usage: factory-worker ${[...workflows.keys()].join("|")} [arguments]`,
    );
  // The volume checks are the same job in every workflow that has caches.
  if (first === "volume") await volumeJob(rest);
  else await route(args.join(" "), args, signal);
});

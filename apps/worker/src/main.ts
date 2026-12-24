// Worker's one executable, `factory-worker <workflow> [arguments]`, compiled
// with Bun. It loads only the named workflow's entry point and runs its main.
//   factory-worker check|test [volume [nix] | sign]
//   factory-worker build [--npm <directory>] [--daemon <name>=<installable>]...
//   factory-worker build volume [nix] | sign | push npm|vcr
//   factory-worker renovate [volume [nix]]
//   factory-worker audit code-quality
import { runEntryPoint } from "./adapters/github.ts";

const workflows = {
  audit: async () => import("./features/audit/index.ts"),
  build: async () => import("./features/build/index.ts"),
  check: async () => import("./features/check/index.ts"),
  renovate: async () => import("./features/renovate/index.ts"),
  test: async () => import("./features/test/index.ts"),
};

const [workflow = "", ...args] = process.argv.slice(2);
await runEntryPoint(async (signal) => {
  if (!Object.hasOwn(workflows, workflow))
    throw new Error(
      `Usage: factory-worker ${Object.keys(workflows).join("|")} [arguments]`,
    );
  // Object.hasOwn above proved workflow is one of these keys.
  const { main } = await workflows[workflow as keyof typeof workflows]();
  await main(args, signal);
});

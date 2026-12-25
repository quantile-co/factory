// Build's Sign job: Check's, then the handoff to the Push jobs. Build's job
// leaves what they push under push/ in the unsigned file: npm/<file>.tgz,
// vcr/<daemon>.image and ghcr/<image>.image. Sign copies each into the
// signed area, which only Sign writes, and passes the Push jobs each file's
// SHA-256 as a job output; they check every download against it.
import { join } from "node:path";
import { writeSigned } from "@quantile-co/factory-shared/server/artifact/signed";
import { entries } from "@quantile-co/factory-shared/server/cache/manifest";
import type { Context } from "../../types.ts";
import { handleSignJob as signCaches } from "../check/handleSignJob.ts";

export async function handleSignJob(context: Context): Promise<void> {
  const unsigned = await signCaches(context);
  const directory = join(unsigned, "push");
  const files: Record<string, string> = {};
  for (const kind of ["npm", "vcr", "ghcr"])
    for (const name of entries(join(directory, kind)))
      files[`${kind}/${name}`] = join(directory, kind, name);
  if (Object.keys(files).length === 0) return;
  const { runner } = context;
  const hashes = writeSigned(
    context.artifacts,
    runner.identity.repository,
    runner.identity.commit,
    files,
  );
  runner.output("push", JSON.stringify(hashes));
  console.log(`Handed ${Object.keys(hashes).join(", ")} to the Push jobs.`);
}

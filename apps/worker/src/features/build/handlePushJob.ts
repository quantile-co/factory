// Build's Push jobs: push what Sign handed over to an outside registry. Sign
// copied each file into the signed area, which only Sign writes, and passed
// its SHA-256 as a job output; this checks every download against that hash
// and pushes only a verified signed commit that passed All. It runs with
// pinned tools and never checks out or runs repository code.
import { readSigned } from "@quantile-co/factory-shared/server/artifact/signed";
import { requireSignedCommit } from "@quantile-co/factory-shared/server/runner/github";
import type { Context, RegistryKind } from "../../types.ts";

// The files Sign handed over for this job: `<kind>/<name>` to SHA-256.
function handed(
  context: Context,
  kind: RegistryKind,
): Array<{ name: string; sha256: string }> {
  if (context.pushHashes === "")
    throw new Error("Sign handed over nothing to push");
  // Sign writes this job output as a JSON object; each entry is checked.
  const hashes = JSON.parse(context.pushHashes) as Record<string, unknown>;
  const result = Object.entries(hashes)
    .filter(([key]) => key.startsWith(`${kind}/`))
    .map(([key, sha256]) => ({ name: key.slice(kind.length + 1), sha256 }));
  for (const { name, sha256 } of result)
    if (
      !/^[\w@+.=-]+$/.test(name) ||
      typeof sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(sha256)
    )
      throw new Error(`Invalid handoff entry ${kind}/${name}`);
  // The checks above narrow each hash to a string.
  return result as Array<{ name: string; sha256: string }>;
}

export async function handlePushJob(
  context: Context,
  kind: RegistryKind,
): Promise<void> {
  const { runner, github } = context;
  const { repository, commit } = runner.identity;
  const registry = context.registry(kind);
  const entries = handed(context, kind);
  // npm's job reads Sign's output only with what its trust relationship
  // grants; the others read it with the runner's own Namespace identity.
  if (kind !== "vcr")
    await requireSignedCommit(github.api, github.token, repository, commit);
  const artifacts =
    kind === "npm"
      ? context.artifacts.as(await runner.login("namespace-push-npm"))
      : context.artifacts;
  // Check every file before pushing any, so a bad one pushes nothing.
  const files = entries.map(({ name, sha256 }) => ({
    name,
    file: readSigned(
      artifacts,
      repository,
      commit,
      `${kind}/${name}`,
      sha256,
      runner.work,
    ),
  }));
  const pushed = await registry.push(files, commit);
  for (const item of pushed) console.log(`Pushed ${item} from ${commit}`);
  const tick = "`";
  runner.summary(
    `Pushed for ${tick}${commit}${tick}:${pushed.map((item) => `\n- ${tick}${item}${tick}`).join("")}\n\n${registry.next}\n`,
  );
}

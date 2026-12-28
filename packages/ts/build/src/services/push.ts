// A Push job: push what Sign passed to an outside registry. Sign copied each
// file into the signed area, which only Sign writes, and passed its SHA-256
// as a job output; this checks every download against that hash and pushes
// only for a commit the registry's rule accepts. It never checks out or
// runs repository code.
import type { Runner } from "@quantile-co/factory-runner/services/runner.ts";
import {
  type Checked,
  type Pushable,
  parsePushables,
  type RegistryKind,
} from "../types/pushable.ts";
import type { Registry } from "./registry.ts";

export interface PushDeps {
  readonly runner: Pick<Runner, "identity" | "summary">;
  readonly registry: Registry;
  /**
   * Fail unless the commit may be pushed: a verified signed commit that
   * passed All. Undefined for a registry that pushes any commit of main.
   */
  readonly requireSignedCommit?: () => Promise<void>;
  /**
   * Download one file from the signed area and check it against the SHA-256
   * Sign passed; returns where it is.
   */
  readonly fetch: (pushable: Pushable) => Promise<string>;
  readonly log: (message: string) => void;
}

/** `output` is Sign's job output: each file's key to its SHA-256, as JSON. */
export async function push(
  { runner, registry, requireSignedCommit, fetch, log }: PushDeps,
  kind: RegistryKind,
  output: string,
): Promise<void> {
  const { commit } = runner.identity;
  const pushables = parsePushables(output, kind);
  await requireSignedCommit?.();
  // Check every file before pushing any, so a bad one pushes nothing.
  const files: Checked[] = [];
  for (const pushable of pushables)
    files.push({ name: pushable.name, file: await fetch(pushable) });
  const pushed = await registry.push(files, commit);
  for (const item of pushed) log(`Pushed ${item} from ${commit}`);
  const tick = "`";
  runner.summary(
    `Pushed for ${tick}${commit}${tick}:${pushed.map((item) => `\n- ${tick}${item}${tick}`).join("")}\n\n${registry.next}\n`,
  );
}

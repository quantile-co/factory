// Renovate's workflow on main asks for a renovate/batch commit that passed
// Check to become main. Only people and the quantile-factory app may update
// main, so the app fast-forwards it, and only when every new commit is one
// the app marked as Renovate's and Check squared passes on the batch.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { isJobTokenCommit } from "../types/commit.ts";
import { checkName, renovateMark } from "../types/mark.ts";
import type { BranchUpdater } from "./branch-updater.ts";
import { type EvaluateDeps, evaluate } from "./evaluate.ts";

export interface MergeDeps extends EvaluateDeps {
  readonly updater: BranchUpdater;
}

/** Whether main is at the commit now, or why it could not get there. */
export type Merged =
  | { readonly merged: true }
  | { readonly merged: false; readonly reason: string };

export async function merge(deps: MergeDeps, sha: string): Promise<Merged> {
  const { reader, updater } = deps;
  const moved: Merged = {
    merged: false,
    reason: `${updater.branch} moved, so ${sha} is no longer a fast-forward`,
  };
  const compared = await reader.compare(sha);
  if (compared === undefined)
    throw new AppError("failed", `${sha} is not a commit in this repository`);
  // A retry after a merge whose response was lost finds main there already.
  if (compared.status === "identical") return { merged: true };
  if (compared.status !== "ahead") return moved;

  let renovate = !compared.partialCommits;
  for (const commit of compared.commits)
    renovate &&=
      isJobTokenCommit(commit) &&
      (await reader.marks(commit.sha)).has(renovateMark);
  if (!renovate)
    throw new AppError(
      "failed",
      "Every new commit must be one Renovate's workflow made and this app marked",
    );
  if ((await evaluate(deps, sha)) !== "success")
    throw new AppError("failed", `${checkName} has not passed on ${sha}`);
  return (await updater.fastForward(sha)) ? { merged: true } : moved;
}

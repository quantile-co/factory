// Renovate's job. Renovate builds a branch per ticked update and the
// factory app marks and checks each one. The updates that pass are rebuilt
// from main as one batch, which gets one Check and one fast-forward of main,
// so each update costs one Check however many are ticked. A batch that fails
// splits in halves; an update that fails alone stays on the Dependency
// Dashboard and fails the run. Only people and the factory app may update
// main (#213), so the app makes the fast-forward.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import {
  type BranchCommit,
  batchBranch,
  type Candidate,
  candidates,
  committed,
  parseReport,
} from "../types/upgrade.ts";
import type { FactoryApp } from "./factory-app.ts";
import type { RepositoryGateway } from "./repository-gateway.ts";
import type { Pass, Upgrader } from "./upgrader.ts";

export interface RunDeps {
  readonly upgrader: Upgrader;
  readonly gateway: RepositoryGateway;
  readonly factoryApp: FactoryApp;
  readonly wait: (milliseconds: number) => Promise<void>;
  readonly log: (message: string) => void;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Merge `green` in batches: each batch that fails splits in halves, each
 * rebuilt from the main the previous half left, so k bad updates cost about
 * k*log2(n) Checks. Returns the updates that fail alone.
 */
export async function bisect(
  green: readonly Candidate[],
  merge: (group: readonly Candidate[]) => Promise<boolean>,
): Promise<Candidate[]> {
  const failing: Candidate[] = [];
  const queue: (readonly Candidate[])[] = [green];
  for (let group = queue.shift(); group; group = queue.shift()) {
    // Each batch starts from the main the one before it left.
    if (await merge(group)) continue;
    const [only] = group;
    if (group.length === 1 && only !== undefined) failing.push(only);
    else {
      const half = Math.floor(group.length / 2);
      queue.unshift(group.slice(0, half), group.slice(half));
    }
  }
  return failing;
}

interface PassOutcome {
  readonly commits: readonly BranchCommit[];
  readonly log: string;
  readonly report: string | undefined;
  /** Why the pass failed, if it did. */
  readonly failure?: string;
}

// Run Renovate, then have the factory app mark whatever it committed, even
// if it then failed, so the gate passes those commits without an owner, and
// dispatch Check on them, since job-token commits start no workflows.
async function pass(deps: RunDeps, request: Pass): Promise<PassOutcome> {
  const { upgrader, gateway, factoryApp, log } = deps;
  const result = await upgrader.run(request);
  if (result.timedOut)
    log(
      `::error::Renovate's ${request.name} pass did not finish in 15 minutes`,
    );
  const commits = committed(result.log);
  for (const [branch, sha] of commits) log(`${branch}\t${sha}`);
  const outcome = { commits, log: result.log, report: result.report };
  try {
    if (commits.length > 0) {
      await factoryApp.mark(commits.map(([, sha]) => sha));
      for (const branch of new Set(commits.map(([name]) => name)))
        await gateway.dispatch(branch);
    }
  } catch (error) {
    return { ...outcome, failure: message(error) };
  }
  return result.status === 0
    ? outcome
    : {
        ...outcome,
        failure: `Renovate's ${request.name} pass failed (${result.status})`,
      };
}

async function requiredPass(deps: RunDeps, name: string): Promise<PassOutcome> {
  const outcome = await pass(deps, { name });
  if (outcome.failure !== undefined)
    throw new AppError("failed", outcome.failure);
  return outcome;
}

// Ask `read` every `interval` until it answers, at most `attempts` times.
async function poll<T>(
  deps: RunDeps,
  attempts: number,
  interval: number,
  read: () => Promise<T | undefined>,
): Promise<T | undefined> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const answer = await read();
    if (answer !== undefined) return answer;
    await deps.wait(interval);
  }
  return undefined;
}

// Wait for the dispatched Check, then for the factory app's All.
async function passed(
  deps: RunDeps,
  branch: string,
  sha: string,
): Promise<boolean> {
  const { gateway, log } = deps;
  const run = await poll(deps, 30, 10_000, async () => gateway.checkRun(sha));
  if (run === undefined) {
    log(`::warning::No Check run started on ${branch} (${sha})`);
    return false;
  }
  // A Check always ends: its job has a time limit.
  const conclusion = await poll(deps, Infinity, 15_000, async () =>
    gateway.conclusion(run),
  );
  if (conclusion !== "success") {
    log(`::warning::Check failed on ${branch}: ${gateway.runUrl(run)}`);
    return false;
  }
  const all = await poll(deps, 30, 10_000, async () => gateway.all(sha));
  if (all !== "success") {
    log(
      `::warning::The factory app's All on ${branch} is '${all ?? "missing"}', not success`,
    );
    return false;
  }
  return true;
}

/**
 * Run Renovate, check each update and merge those that pass. Returns whether
 * every update passed and every passing batch reached main.
 */
export async function run(deps: RunDeps): Promise<boolean> {
  const { gateway, factoryApp, log } = deps;
  let failed = false;
  // Build, check and merge one batch. The factory app fast-forwards main only
  // to a batch of its marked commits that passes Check squared.
  let round = 0;
  const merge = async (group: readonly Candidate[]): Promise<boolean> => {
    round += 1;
    const outcome = await pass(deps, { name: `batch-${round}`, batch: group });
    if (outcome.failure !== undefined) log(outcome.failure);
    const sha = outcome.commits
      .filter(([branch]) => branch === batchBranch)
      .at(-1)?.[1];
    if (sha === undefined) {
      log(
        `::warning::Renovate could not build ${batchBranch} from ${group.map((candidate) => candidate.branchName).join(", ")}`,
      );
      return false;
    }
    if (!(await passed(deps, batchBranch, sha))) return false;
    try {
      await factoryApp.merge(sha);
      await gateway.deleteBranch(batchBranch);
    } catch (error) {
      log(message(error));
      log(
        `::error::${batchBranch} passed Check but the factory app did not fast-forward main to it`,
      );
      failed = true;
    }
    return true;
  };

  // 1. Renovate builds a branch per ticked update; each gets a Check.
  const first = await requiredPass(deps, "first");

  // 2. Wait for the Check on every update branch Renovate still has.
  const branches = (await gateway.branches()).filter(
    ([branch]) => branch !== batchBranch,
  );
  if (first.report === undefined)
    throw new AppError("failed", "Renovate's first pass wrote no report");
  const checked = candidates(parseReport(first.report), first.log, branches);
  // A branch an earlier run left without a Check gets one now.
  for (const candidate of checked)
    if ((await gateway.checkRun(candidate.sha)) === undefined)
      await gateway.dispatch(candidate.branchName);
  const green: Candidate[] = [];
  for (const candidate of checked)
    if (await passed(deps, candidate.branchName, candidate.sha))
      green.push(candidate);
    else {
      log(
        `::error::${candidate.branchName} does not pass Check; it stays on the Dependency Dashboard`,
      );
      failed = true;
    }
  if (green.length === 0) return !failed;

  // 3. Rebuild all green updates from main as one batch with one Check and
  // one fast-forward.
  for (const candidate of await bisect(green, merge)) {
    log(
      `::error::${candidate.branchName} fails Check when rebuilt on main; it stays on the Dependency Dashboard`,
    );
    failed = true;
  }

  // 4. A last normal run prunes the merged updates' branches, rebases the
  // rest for the next run and refreshes the Dependency Dashboard.
  await requiredPass(deps, "last");
  return !failed;
}

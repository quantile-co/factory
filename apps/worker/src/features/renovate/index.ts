// Renovate's entry point, run from the pinned Factory source:
//   index.ts             Renovate, then Check on each branch and one batch
//   index.ts volume nix | volume   the cache volume checks
// Renovate's workflow step. Renovate builds a branch per ticked update and the
// factory app marks and checks each one. The updates that pass are rebuilt
// from main as one batch, which gets one Check and one fast-forward of main,
// so each update costs one Check however many are ticked. A batch that fails
// splits in halves; an update that fails alone stays on the Dependency
// Dashboard and fails the run. Only people and the factory app may update
// main (#213), so the app makes the fast-forward. The step runs it with the
// pinned Node from the pinned source, in the repository's dev shell, where
// Renovate updates lockfiles with the repository's own pnpm and Nix.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  audience,
  factoryApi,
  factoryAppId,
  type RenovateRoutes,
} from "#shared/features/renovate/types.ts";
import {
  githubIdentity,
  runEntryPoint,
  withWork,
} from "../../adapters/github.ts";
import { namespace } from "../../adapters/namespace.ts";
import { checkNix } from "../../cache/nix.ts";
import { checkVolume } from "../../steps/volume.ts";
import type { Identity } from "../../types.ts";

export interface Upgrade {
  readonly depName?: string;
  readonly packageFile?: string;
  readonly updateType?: string;
  readonly newVersion?: string | null;
  readonly newDigest?: string | null;
}
export interface Candidate {
  readonly branchName: string;
  readonly sha: string;
  readonly upgrades: readonly Upgrade[];
}
interface Report {
  readonly repositories: Readonly<
    Record<
      string,
      {
        readonly branches: ReadonlyArray<{
          readonly branchName: string;
          readonly upgrades: readonly Upgrade[];
        }>;
      }
    >
  >;
}

const batchBranch = "renovate/batch";

function where(upgrade: Upgrade, names: ReadonlyArray<keyof Upgrade>): string {
  return names
    .filter((name) => upgrade[name] != null)
    .map((name) => `${name} = ${JSON.stringify(upgrade[name])}`)
    .join(" and ");
}

/**
 * Run-only Renovate config that rebuilds `group`'s exact updates from main as
 * one branch, renovate/batch. Everything else is off, and silent mode leaves
 * the Dependency Dashboard alone.
 */
export function batchConfig(group: readonly Candidate[]): object {
  const rules = group
    .flatMap((candidate) => candidate.upgrades)
    .flatMap((upgrade) => {
      const named = where(upgrade, ["depName", "packageFile"]);
      const digest = upgrade.updateType === "digest";
      return [
        // Only the version or digest that passed Check, ticked or not yet old
        // enough, so the batch never picks up a release nobody checked.
        {
          matchJsonata: [named],
          enabled: true,
          minimumReleaseAge: null,
          ...(upgrade.newVersion == null || digest
            ? {}
            : {
                allowedVersions: `/^${upgrade.newVersion.replace(/[.+]/g, "\\$&")}$/`,
              }),
        },
        ...(upgrade.newDigest != null && digest
          ? [
              {
                matchJsonata: [
                  `${named} and $exists(newDigest) and newDigest != ${JSON.stringify(upgrade.newDigest)}`,
                ],
                enabled: false,
              },
            ]
          : []),
        {
          matchJsonata: [
            where(upgrade, [
              "depName",
              "packageFile",
              "updateType",
              "newVersion",
              "newDigest",
            ]),
          ],
          groupName: "checked dependencies",
          groupSingleUpdates: true,
          group: {
            branchTopic: "batch",
            commitMessageTopic: "checked dependencies",
          },
          commitBodyTable: true,
          dependencyDashboardApproval: false,
        },
      ];
    });
  return {
    mode: "silent",
    pruneStaleBranches: false,
    packageRules: [{ matchPackageNames: ["*"], enabled: false }, ...rules],
  };
}

function logLines(log: string): Array<Record<string, unknown>> {
  return (
    log
      .split("\n")
      .filter((line) => line.trim() !== "")
      // Renovate's log file holds one JSON object per line; callers read only
      // fields they check.
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  );
}
/** The branch and commit of each branch Renovate created or updated. */
export function committed(log: string): Array<[string, string]> {
  return logLines(log)
    .filter(
      (line) => line.msg === "Branch created" || line.msg === "Branch updated",
    )
    .map((line) => [String(line.branch), String(line.commitSha)]);
}

/**
 * The update branches to check and batch: those the report knows, except
 * branches Renovate held back for minimumReleaseAge, which keep an older
 * update than the report lists, and workflow-file updates, which a person
 * applies.
 */
export function candidates(
  report: Report,
  log: string,
  branches: ReadonlyArray<readonly [string, string]>,
): Candidate[] {
  const held = new Set(
    logLines(log)
      .filter((line) =>
        String(line.msg).startsWith(
          "Branch updating is skipped because internalChecksFilter",
        ),
      )
      .map((line) => line.branch),
  );
  const known = Object.values(report.repositories).flatMap(
    (repository) => repository.branches,
  );
  return branches.flatMap(([branch, sha]) =>
    held.has(branch)
      ? []
      : known
          .filter(
            (entry) =>
              entry.branchName === branch &&
              entry.upgrades.every(
                (upgrade) =>
                  !(upgrade.packageFile ?? "").startsWith(".github/workflows/"),
              ),
          )
          .map((entry) => ({
            branchName: branch,
            sha,
            upgrades: entry.upgrades.map(
              ({
                depName,
                packageFile,
                updateType,
                newVersion,
                newDigest,
              }) => ({
                depName,
                packageFile,
                updateType,
                newVersion,
                newDigest,
              }),
            ),
          })),
  );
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
  const queue: Array<readonly Candidate[]> = [green];
  for (let group = queue.shift(); group; group = queue.shift()) {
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

async function renovate(
  env: NodeJS.ProcessEnv,
  identity: Identity,
): Promise<number> {
  const temp = env.RUNNER_TEMP ?? "";
  const repository = env.GITHUB_REPOSITORY ?? "";
  const base = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}`;
  const api = async (method: string, path: string, body?: object) => {
    const response = await fetch(
      path.startsWith("https://") ? path : base + path,
      {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${env.GH_TOKEN ?? ""}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
    );
    if (!response.ok)
      throw new Error(
        `GitHub API ${method} ${path} failed (HTTP ${response.status})`,
      );
    return response;
  };
  // GitHub's REST API documents each shape read below.
  const get = async <T>(path: string) =>
    (await (await api("GET", path)).json()) as T;
  const dispatch = async (branch: string) =>
    api("POST", "/actions/workflows/check.yaml/dispatches", { ref: branch });
  const checkRun = async (sha: string) =>
    (
      await get<{ workflow_runs: Array<{ id: number }> }>(
        `/actions/workflows/check.yaml/runs?head_sha=${sha}&event=workflow_dispatch`,
      )
    ).workflow_runs[0]?.id;

  // POST `body` to the factory app's `route` with this run's OIDC token,
  // which proves the call comes from this workflow on main.
  const factory = async <Route extends keyof RenovateRoutes>(
    route: Route,
    body: RenovateRoutes[Route],
  ) => {
    const token = await identity.token(audience);
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`${factoryApi}/${route}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        if (response.ok) return;
        throw new Error(
          `The factory app's ${route} failed (HTTP ${response.status}): ${await response.text()}`,
        );
      } catch (error) {
        if (attempt === 3) throw error;
        await delay(1000 * 2 ** attempt);
      }
    }
  };

  // Run Renovate, then have the factory app mark whatever it committed, even
  // if it then failed, so the gate passes those commits without an owner, and
  // dispatch Check on them, since job-token commits start no workflows. A
  // pass takes a minute or two; a hung one fails after 15 minutes instead of
  // holding the job to its limit.
  let commits: Array<[string, string]> = [];
  const pass = async (name: string, extra: NodeJS.ProcessEnv = {}) => {
    const log = join(temp, `renovate-${name}.ndjson`);
    writeFileSync(log, "");
    const child = spawn(join(temp, "renovate/bin/renovate"), {
      stdio: "inherit",
      env: {
        ...env,
        ...extra,
        LOG_FILE: log,
        RENOVATE_REPORT_TYPE: "file",
        RENOVATE_REPORT_PATH: join(temp, `report-${name}.json`),
      },
    });
    let timedOut = false;
    const stop = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 60_000).unref();
    }, 15 * 60_000);
    const status = await new Promise<number>((done, fail) => {
      child.on("error", fail);
      child.on("close", (code) => done(code ?? 1));
    });
    clearTimeout(stop);
    if (timedOut)
      console.log(
        `::error::Renovate's ${name} pass did not finish in 15 minutes`,
      );
    commits = committed(readFileSync(log, "utf8"));
    for (const [branch, sha] of commits) console.log(`${branch}\t${sha}`);
    if (commits.length > 0) {
      await factory("renovate", { commits: commits.map(([, sha]) => sha) });
      for (const branch of new Set(commits.map(([branch]) => branch)))
        await dispatch(branch);
    }
    if (status !== 0)
      throw new Error(`Renovate's ${name} pass failed (${status})`);
  };

  // Wait for the dispatched Check, then for the factory app's All.
  const passed = async (branch: string, sha: string) => {
    let run: number | undefined;
    for (let i = 0; i < 30 && run === undefined; i++) {
      run = await checkRun(sha);
      if (run === undefined) await delay(10_000);
    }
    if (run === undefined) {
      console.log(`::warning::No Check run started on ${branch} (${sha})`);
      return false;
    }
    let conclusion: string | null = null;
    for (;;) {
      const state = await get<{ status: string; conclusion: string | null }>(
        `/actions/runs/${run}`,
      );
      if (state.status === "completed") {
        conclusion = state.conclusion;
        break;
      }
      await delay(15_000);
    }
    if (conclusion !== "success") {
      console.log(
        `::warning::Check failed on ${branch}: ${env.GITHUB_SERVER_URL}/${repository}/actions/runs/${run}`,
      );
      return false;
    }
    let all: string | null | undefined;
    for (let i = 0; i < 30 && all === undefined; i++) {
      const { check_runs } = await get<{
        check_runs: Array<{ status: string; conclusion: string | null }>;
      }>(`/commits/${sha}/check-runs?check_name=All&app_id=${factoryAppId}`);
      all = check_runs.find(
        (check) => check.status === "completed",
      )?.conclusion;
      if (all === undefined) await delay(10_000);
    }
    if (all !== "success") {
      console.log(
        `::warning::The factory app's All on ${branch} is '${all ?? "missing"}', not success`,
      );
      return false;
    }
    return true;
  };

  let failed = false;
  // Build, check and merge one batch. The factory app fast-forwards main only
  // to a batch of its marked commits that passes Check squared.
  let round = 0;
  const merge = async (group: readonly Candidate[]) => {
    round += 1;
    const config = join(temp, `batch-${round}.json`);
    writeFileSync(config, JSON.stringify(batchConfig(group)));
    try {
      await pass(`batch-${round}`, {
        RENOVATE_X_STATIC_REPO_CONFIG_FILE: config,
        RENOVATE_CHECKED_BRANCHES: batchBranch,
      });
    } catch (error) {
      console.log(error instanceof Error ? error.message : String(error));
    }
    const sha = commits
      .filter(([branch]) => branch === batchBranch)
      .at(-1)?.[1];
    if (sha === undefined) {
      console.log(
        `::warning::Renovate could not build ${batchBranch} from ${group.map((c) => c.branchName).join(", ")}`,
      );
      return false;
    }
    if (!(await passed(batchBranch, sha))) return false;
    try {
      await factory("renovate/merge", { sha });
      await api("DELETE", `/git/refs/heads/${batchBranch}`);
    } catch (error) {
      console.log(error instanceof Error ? error.message : String(error));
      console.log(
        `::error::${batchBranch} passed Check but the factory app did not fast-forward main to it`,
      );
      failed = true;
    }
    return true;
  };

  // 1. Renovate builds a branch per ticked update; each gets a Check.
  await pass("first");

  // 2. Wait for the Check on every update branch Renovate still has.
  const branches: Array<[string, string]> = [];
  for (
    let next: string | undefined =
      `/git/matching-refs/heads/renovate/?per_page=100`;
    next !== undefined;
  ) {
    const response = await api("GET", next);
    // GitHub's REST API documents this shape.
    for (const ref of (await response.json()) as Array<{
      ref: string;
      object: { sha: string };
    }>) {
      const branch = ref.ref.replace(/^refs\/heads\//, "");
      if (branch !== batchBranch) branches.push([branch, ref.object.sha]);
    }
    next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  }
  // Renovate's file report has this shape; candidates reads only these fields.
  const report = JSON.parse(
    readFileSync(join(temp, "report-first.json"), "utf8"),
  ) as Report;
  const checked = candidates(
    report,
    readFileSync(join(temp, "renovate-first.ndjson"), "utf8"),
    branches,
  );
  // A branch an earlier run left without a Check gets one now.
  for (const candidate of checked)
    if ((await checkRun(candidate.sha)) === undefined)
      await dispatch(candidate.branchName);
  const green: Candidate[] = [];
  for (const candidate of checked)
    if (await passed(candidate.branchName, candidate.sha))
      green.push(candidate);
    else {
      console.log(
        `::error::${candidate.branchName} does not pass Check; it stays on the Dependency Dashboard`,
      );
      failed = true;
    }
  if (green.length === 0) return failed ? 1 : 0;

  // 3. Rebuild all green updates from main as one batch with one Check and
  // one fast-forward.
  for (const candidate of await bisect(green, merge)) {
    console.log(
      `::error::${candidate.branchName} fails Check when rebuilt on main; it stays on the Dependency Dashboard`,
    );
    failed = true;
  }

  // 4. A last normal run prunes the merged updates' branches, rebases the
  // rest for the next run and refreshes the Dependency Dashboard.
  await pass("last");
  return failed ? 1 : 0;
}

export async function main(args: readonly string[]): Promise<void> {
  const env = process.env;
  const identity = githubIdentity(env);
  const command = args.join(" ");
  if (command === "volume nix")
    console.log(
      checkNix(
        "/",
        join(env.RUNNER_TEMP ?? "", "nix-static"),
        env.QUANTILE_FACTORY_TRUSTED_KEYS ?? "",
      ),
    );
  else if (command === "volume")
    await withWork(env, (work) =>
      checkVolume(namespace(env, work, identity), env),
    );
  else if (command === "") process.exitCode = await renovate(env, identity);
  else throw new Error("Usage: index.ts [volume [nix]]");
}

if (import.meta.main)
  await runEntryPoint(async () => main(process.argv.slice(2)));

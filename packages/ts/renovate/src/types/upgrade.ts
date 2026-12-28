// What Renovate reports about its work: the updates on each branch, the
// branches it committed to, and the config that rebuilds a set of checked
// updates from main as one batch.

/** One dependency update, as Renovate's report lists it. */
export interface Upgrade {
  readonly depName?: string;
  readonly packageFile?: string;
  readonly updateType?: string;
  readonly newVersion?: string | null;
  readonly newDigest?: string | null;
}

/** An update branch that may join a batch, at the commit Check ran on. */
export interface Candidate {
  readonly branchName: string;
  readonly sha: string;
  readonly upgrades: readonly Upgrade[];
}

/** Renovate's file report, as far as Factory reads it. */
export interface Report {
  readonly repositories: Readonly<
    Record<
      string,
      {
        readonly branches: readonly {
          readonly branchName: string;
          readonly upgrades: readonly Upgrade[];
        }[];
      }
    >
  >;
}

/** A branch Renovate committed to, and the commit. */
export type BranchCommit = readonly [branch: string, sha: string];

/** The one branch every batch is built on. */
export const batchBranch = "renovate/batch";

function where(upgrade: Upgrade, names: readonly (keyof Upgrade)[]): string {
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
                allowedVersions: `/^${upgrade.newVersion.replace(/[.+]/gu, "\\$&")}$/`,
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
    // Renovate forces groupName: null on security updates, which would keep
    // them on their own branch and out of the batch.
    vulnerabilityAlerts: { groupName: "checked dependencies" },
    packageRules: [{ matchPackageNames: ["*"], enabled: false }, ...rules],
  };
}

function logLines(log: string): Record<string, unknown>[] {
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
export function committed(log: string): BranchCommit[] {
  return logLines(log)
    .filter(
      (line) => line.msg === "Branch created" || line.msg === "Branch updated",
    )
    .map((line) => [String(line.branch), String(line.commitSha)]);
}

/** Renovate's report, from the text of the file it wrote. */
export function parseReport(text: string): Report {
  // Renovate's file report has this shape; candidates reads only these fields.
  return JSON.parse(text) as Report;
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
  branches: readonly BranchCommit[],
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

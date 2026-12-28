// Check squared, the check on the checks: a pushed commit passes when the
// All job of its own Check workflow passed and it changes no protected file,
// or an organization owner allowed the change.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { type Change, isJobTokenCommit } from "../types/commit.ts";
import { isRenovateConfig } from "../types/dependency-file.ts";
import {
  allowedMark,
  checkName,
  ciCheck,
  renovateMark,
} from "../types/mark.ts";
import {
  factoryConfigFile,
  isProtected,
  parseProtectedPaths,
} from "../types/protected-files.ts";
import type { Verdict } from "../types/verdict.ts";
import type { CiState, CommitReader } from "./commit-reader.ts";
import type { CheckRun, Reporter } from "./reporter.ts";

export interface EvaluateDeps {
  readonly reader: CommitReader;
  readonly reporter: Reporter;
}

/** How Check squared stands on a commit after an evaluation. */
export type Outcome = "success" | "failure" | "action_required" | "in_progress";

const held = "An owner must allow this change";

const listed = (paths: readonly string[]): string =>
  paths
    .slice(0, 50)
    .map((path) => `- \`${path}\``)
    .concat(paths.length > 50 ? [`- and ${paths.length - 50} more`] : [])
    .join("\n");

/** Whether a change needs an owner, from what GitHub says it changes. */
export function decide({
  files,
  commits,
  marked,
  truncated,
  protectedPaths,
}: Change): Verdict {
  if (truncated)
    return {
      conclusion: "action_required",
      title: held,
      summary:
        "GitHub returned only part of this comparison, so it cannot list every changed file.",
    };
  if (protectedPaths === undefined)
    return {
      conclusion: "action_required",
      title: held,
      summary: `\`${factoryConfigFile}\` on the default branch is not a JSON object of only \`check\` and \`check-squared\`, where \`check-squared\` is an object with only a \`protectedPaths\` array of strings, so Check squared cannot tell which files this repository protects.`,
    };
  // Renovate's own configuration needs an owner in every repository, listed
  // or not: otherwise Renovate could widen what it may change.
  const gated = files.filter(
    (path) => isProtected(path, protectedPaths) || isRenovateConfig(path),
  );
  if (gated.length === 0)
    return {
      conclusion: "success",
      title: "No check files changed",
      summary:
        "No file that could game the checks changed since the default branch.",
    };
  const renovate =
    commits.length > 0 &&
    commits.every(
      (commit) => isJobTokenCommit(commit) && marked.has(commit.sha),
    );
  const renovateConfig = gated.filter(isRenovateConfig);
  if (renovate && renovateConfig.length === 0)
    return {
      conclusion: "success",
      title: "Verified Renovate update",
      summary: `Every new commit is a verified commit from Renovate's main workflow, so these files need no owner:\n\n${listed(gated)}`,
    };
  return {
    conclusion: "action_required",
    title: held,
    summary: `${renovate ? "Renovate changed its own configuration" : "This change touches files that could game the checks"}. An organization owner must allow it:\n\n${listed(renovate ? renovateConfig : gated)}`,
  };
}

async function change(
  reader: CommitReader,
  sha: string,
  headMarks: ReadonlyMap<string, string>,
): Promise<Change> {
  const [compared, config] = await Promise.all([
    reader.compare(sha),
    reader.config(),
  ]);
  if (compared === undefined)
    throw new AppError("upstream", `GitHub cannot compare ${sha}`);
  // Look up Renovate marks only when they could exempt the change.
  const marked = new Set<string>();
  if (compared.commits.every(isJobTokenCommit))
    for (const commit of compared.commits) {
      const marks =
        commit.sha === sha ? headMarks : await reader.marks(commit.sha);
      if (marks.has(renovateMark)) marked.add(commit.sha);
    }
  return {
    files: compared.files,
    commits: compared.commits,
    marked,
    truncated: compared.partialFiles || compared.partialCommits,
    protectedPaths: config === undefined ? [] : parseProtectedPaths(config),
  };
}

const ciSummaries: Readonly<Record<CiState, string>> = {
  passed: "The All job of this commit's Check workflow passed.",
  pending: "Waiting for the All job of this commit's Check workflow.",
  failed:
    "The All job of this commit's Check workflow did not pass, or a commit status named All is set on this commit. Only the Check workflow may report All.",
};

function result(
  state: CiState,
  verdict: Verdict,
  allowedBy: string | undefined,
): CheckRun {
  const summary = `${verdict.summary}\n\n${ciSummaries[state]}`;
  if (state === "failed")
    return {
      name: checkName,
      conclusion: "failure",
      title: "All did not pass on this commit",
      summary,
    };
  if (verdict.conclusion !== "success" && allowedBy === undefined)
    return {
      name: checkName,
      conclusion: "action_required",
      title: verdict.title,
      summary,
      allow: true,
    };
  if (state === "pending")
    return { name: checkName, title: "Waiting for All", summary };
  return {
    name: checkName,
    conclusion: "success",
    title: verdict.conclusion === "success" ? verdict.title : (allowedBy ?? ""),
    summary,
  };
}

/** The app's own All, which main requires, mirrors the real All job. */
function all(state: CiState): CheckRun {
  const summary = ciSummaries[state];
  if (state === "pending")
    return { name: ciCheck, title: "Waiting for Check", summary };
  return state === "passed"
    ? { name: ciCheck, conclusion: "success", title: "Check passed", summary }
    : {
        name: ciCheck,
        conclusion: "failure",
        title: "Check did not pass",
        summary,
      };
}

/**
 * Evaluate Check squared on a commit and report it, with the app's own All.
 * `allowedNow` is the title of an Allow mark posted a moment ago, which
 * GitHub may not list yet.
 */
export async function evaluate(
  { reader, reporter }: EvaluateDeps,
  sha: string,
  allowedNow?: string,
): Promise<Outcome> {
  const headMarks = await reader.marks(sha);
  const [state, changed] = await Promise.all([
    reader.ci(sha),
    change(reader, sha, headMarks),
  ]);
  const run = result(
    state,
    decide(changed),
    allowedNow ?? headMarks.get(allowedMark),
  );
  await reporter.post(sha, run);
  await reporter.post(sha, all(state));
  return run.conclusion ?? "in_progress";
}

/** Who clicked Allow on a held commit. */
export interface Sender {
  readonly login: string;
  /** GitHub's account type; only a `User` can be an owner. */
  readonly type: string;
}

/**
 * An organization owner's Allow on a held commit: leave the Allow mark and
 * evaluate again. Anyone else is forbidden.
 */
export async function allow(
  deps: EvaluateDeps,
  sha: string,
  sender: Sender,
): Promise<Outcome> {
  const { reader, reporter } = deps;
  if (sender.type !== "User" || !(await reader.isOwner(sender.login)))
    throw new AppError("forbidden", "Only an organization owner can allow");
  const title = `Allowed by ${sender.login}`;
  await reporter.post(sha, {
    name: allowedMark,
    conclusion: "success",
    title,
    summary: `Organization owner @${sender.login} allowed the change to files that could game the checks.`,
  });
  return evaluate(deps, sha, title);
}

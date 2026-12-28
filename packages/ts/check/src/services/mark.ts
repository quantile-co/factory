// Renovate's workflow on main reports the commits Renovate just made. Each
// one that GitHub signed for the job token, and that changes only dependency
// files, gets the quantile-factory app's Renovate mark, so Check squared
// lets it change dependency pins without an owner. Anything else Renovate
// changes needs an owner's Allow.
import { isJobTokenCommit } from "../types/commit.ts";
import { isDependencyFile } from "../types/dependency-file.ts";
import { renovateMark } from "../types/mark.ts";
import { type EvaluateDeps, evaluate } from "./evaluate.ts";

/** Which of the reported commits got the mark. */
export interface Marked {
  readonly marked: readonly string[];
  readonly rejected: readonly string[];
}

export async function mark(
  deps: EvaluateDeps,
  commits: readonly string[],
): Promise<Marked> {
  const { reader, reporter } = deps;
  const marked: string[] = [];
  const rejected: string[] = [];
  for (const sha of new Set(commits)) {
    const found = await reader.commit(sha);
    if (
      found === undefined ||
      !isJobTokenCommit(found.commit) ||
      found.files.length === 0 ||
      found.partial ||
      !found.files.every(isDependencyFile)
    ) {
      rejected.push(sha);
      continue;
    }
    await reporter.post(sha, {
      name: renovateMark,
      conclusion: "success",
      title: "Made by Renovate on main",
      summary:
        "Renovate's workflow on main made this commit with its job token.",
    });
    await evaluate(deps, sha);
    marked.push(sha);
  }
  return { marked, rejected };
}

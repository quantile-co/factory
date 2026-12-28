// The Reporter that posts check runs with GitHub's REST API, as the
// quantile-factory app's installation in the commit's repository.
import type { GitHub } from "@quantile-co/factory-github/adapters/github-client.ts";
import type { Repository } from "@quantile-co/factory-github/types/repository.ts";
import type { CheckRun, Reporter } from "../services/reporter.ts";
import { allowAction } from "../types/mark.ts";

export class GitHubReporter implements Reporter {
  readonly #github: GitHub;
  readonly #repository: Repository;

  constructor(github: GitHub, repository: Repository) {
    this.#github = github;
    this.#repository = repository;
  }

  async post(sha: string, run: CheckRun): Promise<void> {
    const { full_name: name, default_branch: branch } = this.#repository;
    await this.#github(`/repos/${name}/check-runs`, {
      method: "POST",
      body: JSON.stringify({
        name: run.name,
        head_sha: sha,
        ...(run.conclusion === undefined
          ? { status: "in_progress" }
          : { conclusion: run.conclusion }),
        ...(run.allow === true
          ? {
              details_url: `https://github.com/${name}/compare/${branch}...${sha}`,
              actions: [
                {
                  label: "Allow",
                  description: "An organization owner allows the change",
                  identifier: allowAction,
                },
              ],
            }
          : {}),
        output: { title: run.title, summary: run.summary },
      }),
    });
  }
}

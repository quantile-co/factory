// The BranchUpdater that moves the default branch with GitHub's REST API,
// as the quantile-factory app, which main's ruleset lets update it.
import {
  type GitHub,
  isGitHubStatus,
} from "@quantile-co/factory-github/adapters/github-client.ts";
import type { Repository } from "@quantile-co/factory-github/types/repository.ts";
import type { BranchUpdater } from "../services/branch-updater.ts";

export class GitHubBranchUpdater implements BranchUpdater {
  readonly branch: string;
  readonly #github: GitHub;
  readonly #repository: Repository;

  constructor(github: GitHub, repository: Repository) {
    this.#github = github;
    this.#repository = repository;
    this.branch = repository.default_branch;
  }

  async fastForward(sha: string): Promise<boolean> {
    try {
      await this.#github(
        `/repos/${this.#repository.full_name}/git/refs/heads/${encodeURIComponent(this.branch)}`,
        { method: "PATCH", body: JSON.stringify({ sha, force: false }) },
      );
      return true;
    } catch (error) {
      // GitHub refuses a ref update that is not a fast-forward.
      if (isGitHubStatus(error, 422)) return false;
      throw error;
    }
  }
}

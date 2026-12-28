// The CommitReader that asks GitHub's REST API, as the quantile-factory
// app's installation in the commit's repository.
import {
  type GitHub,
  isGitHubStatus,
  isOwner,
} from "@quantile-co/factory-github/adapters/github-client.ts";
import type { Repository } from "@quantile-co/factory-github/types/repository.ts";
import type {
  CiState,
  CommitChange,
  CommitReader,
  Comparison,
} from "../services/commit-reader.ts";
import type { Commit } from "../types/commit.ts";
import { ciCheck } from "../types/mark.ts";
import { factoryConfigFile } from "../types/protected-files.ts";

const ciWorkflow = ".github/workflows/check.yaml";
// GitHub lists at most 300 changed files for a commit or a comparison.
const maxFiles = 300;

interface ChangedFile {
  readonly filename: string;
  readonly previous_filename?: string;
}

interface Job {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

const paths = (files: readonly ChangedFile[]): string[] =>
  files.flatMap((file) =>
    file.previous_filename === undefined
      ? [file.filename]
      : [file.filename, file.previous_filename],
  );

/** What GitHub returned, or undefined when the SHA is not in the repository. */
async function found(read: Promise<unknown>): Promise<unknown> {
  try {
    return await read;
  } catch (error) {
    if (!isGitHubStatus(error, 404, 422)) throw error;
    return undefined;
  }
}

export class GitHubCommitReader implements CommitReader {
  readonly #github: GitHub;
  readonly #repository: Repository;
  readonly #appId: string;

  /** Reads `repository` as the app whose ID is `appId`. */
  constructor(github: GitHub, repository: Repository, appId: string) {
    this.#github = github;
    this.#repository = repository;
    this.#appId = appId;
  }

  get #repo(): string {
    return `/repos/${this.#repository.full_name}`;
  }

  async marks(sha: string): Promise<ReadonlyMap<string, string>> {
    // GitHub documents this response shape for a commit's check runs.
    const { check_runs: runs } = (await this.#github(
      `${this.#repo}/commits/${sha}/check-runs?app_id=${this.#appId}&filter=all&per_page=100`,
    )) as {
      check_runs: {
        name: string;
        conclusion: string | null;
        output: { title: string | null };
      }[];
    };
    return new Map(
      runs
        .filter(({ conclusion }) => conclusion === "success")
        .map(({ name, output }) => [name, output.title ?? ""]),
    );
  }

  /**
   * It reads the job itself: any workflow's job token can post a commit
   * status, or with checks write a check run, named All on any commit, so a
   * commit status named All fails the commit and check runs don't count.
   */
  async ci(sha: string): Promise<CiState> {
    // GitHub documents this response shape for a commit's combined status.
    const { statuses } = (await this.#github(
      `${this.#repo}/commits/${sha}/status?per_page=100`,
    )) as { statuses: { context: string }[] };
    if (statuses.some(({ context }) => context === ciCheck)) return "failed";
    // GitHub documents this response shape for a repository's workflow runs.
    const { workflow_runs: workflowRuns } = (await this.#github(
      `${this.#repo}/actions/runs?head_sha=${sha}&per_page=100`,
    )) as { workflow_runs: { id: number; path: string; head_sha: string }[] };
    const jobs: Job[] = [];
    for (const run of workflowRuns)
      if (run.path === ciWorkflow && run.head_sha === sha) {
        // GitHub documents this response shape for a workflow run's jobs.
        const listed = (await this.#github(
          `${this.#repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
        )) as { jobs: Job[] };
        jobs.push(...listed.jobs.filter(({ name }) => name === ciCheck));
      }
    if (jobs.some(({ conclusion }) => conclusion === "success"))
      return "passed";
    if (jobs.length === 0 || jobs.some(({ status }) => status !== "completed"))
      return "pending";
    return "failed";
  }

  async compare(sha: string): Promise<Comparison | undefined> {
    const base = encodeURIComponent(this.#repository.default_branch);
    // GitHub documents this response shape for a commit comparison.
    const compared = (await found(
      this.#github(`${this.#repo}/compare/${base}...${sha}?per_page=100`),
    )) as
      | {
          status: string;
          files?: ChangedFile[];
          commits: Commit[];
          total_commits: number;
        }
      | undefined;
    if (compared === undefined) return undefined;
    const files = compared.files ?? [];
    return {
      status: compared.status,
      files: paths(files),
      commits: compared.commits,
      partialFiles: files.length >= maxFiles,
      // GitHub pages the commits.
      partialCommits: compared.commits.length < compared.total_commits,
    };
  }

  async commit(sha: string): Promise<CommitChange | undefined> {
    // GitHub documents this response shape for a commit.
    const commit = (await found(
      this.#github(`${this.#repo}/commits/${sha}?per_page=${maxFiles}`),
    )) as (Commit & { files?: ChangedFile[] }) | undefined;
    if (commit === undefined) return undefined;
    const files = commit.files ?? [];
    return { commit, files: paths(files), partial: files.length >= maxFiles };
  }

  async config(): Promise<string | undefined> {
    try {
      // GitHub documents this response shape for a file's contents.
      const { content } = (await this.#github(
        `${this.#repo}/contents/${factoryConfigFile}?ref=${encodeURIComponent(this.#repository.default_branch)}`,
      )) as { content?: string };
      return Buffer.from(content ?? "", "base64").toString("utf8");
    } catch (error) {
      if (isGitHubStatus(error, 404)) return undefined;
      throw error;
    }
  }

  async isOwner(login: string): Promise<boolean> {
    return isOwner(this.#github, this.#repository.owner.login, login);
  }
}

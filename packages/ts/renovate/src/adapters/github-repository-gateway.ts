import { factoryAppId } from "@quantile-co/factory-check/types/renovate-contract.ts";
// The RepositoryGateway on GitHub's REST API, called with the job's token.
// The token cannot change .github/workflows/, so it can dispatch Check and
// read its runs, and nothing here can change what Check does.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { RepositoryGateway } from "../services/repository-gateway.ts";
import type { BranchCommit } from "../types/upgrade.ts";

export interface GitHubRepositoryOptions {
  /** GitHub's REST API origin. */
  readonly api: string;
  /** GitHub's web origin. */
  readonly server: string;
  /** The job's token. */
  readonly token: string;
  /** `owner/name`. */
  readonly repository: string;
}

const nextLink = /<(?<next>[^>]+)>;\s*rel="next"/u;

export class GitHubRepositoryGateway implements RepositoryGateway {
  readonly #options: GitHubRepositoryOptions;

  constructor(options: GitHubRepositoryOptions) {
    this.#options = options;
  }

  // `path` is from the repository, or a whole URL GitHub gave for a next page.
  async #request(
    method: string,
    path: string,
    body?: object,
  ): Promise<Response> {
    const { api, repository, token } = this.#options;
    const response = await fetch(
      path.startsWith("https://") || path.startsWith("http://")
        ? path
        : `${api}/repos/${repository}${path}`,
      {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    if (!response.ok)
      throw new AppError(
        "upstream",
        `GitHub API ${method} ${path} failed (HTTP ${response.status})`,
      );
    return response;
  }

  async #get<T>(path: string): Promise<T> {
    const response = await this.#request("GET", path);
    // GitHub's REST API documents each shape a caller names.
    return (await response.json()) as T;
  }

  async branches(): Promise<BranchCommit[]> {
    const branches: BranchCommit[] = [];
    let next: string | undefined =
      "/git/matching-refs/heads/renovate/?per_page=100";
    while (next !== undefined) {
      const response = await this.#request("GET", next);
      // GitHub's REST API documents this shape.
      const refs = (await response.json()) as {
        ref: string;
        object: { sha: string };
      }[];
      for (const ref of refs)
        branches.push([ref.ref.replace(/^refs\/heads\//u, ""), ref.object.sha]);
      next = nextLink.exec(response.headers.get("link") ?? "")?.groups?.next;
    }
    return branches;
  }

  async dispatch(branch: string): Promise<void> {
    await this.#request("POST", "/actions/workflows/check.yaml/dispatches", {
      ref: branch,
    });
  }

  async checkRun(sha: string): Promise<number | undefined> {
    const { workflow_runs: runs } = await this.#get<{
      workflow_runs: { id: number }[];
    }>(
      `/actions/workflows/check.yaml/runs?head_sha=${sha}&event=workflow_dispatch`,
    );
    return runs[0]?.id;
  }

  async conclusion(run: number): Promise<string | undefined> {
    const state = await this.#get<{
      status: string;
      conclusion: string | null;
    }>(`/actions/runs/${run}`);
    if (state.status !== "completed") return undefined;
    return state.conclusion ?? "missing";
  }

  async all(sha: string): Promise<string | undefined> {
    const { check_runs: runs } = await this.#get<{
      check_runs: { status: string; conclusion: string | null }[];
    }>(`/commits/${sha}/check-runs?check_name=All&app_id=${factoryAppId}`);
    const completed = runs.find((check) => check.status === "completed");
    if (completed === undefined) return undefined;
    return completed.conclusion ?? "missing";
  }

  async deleteBranch(branch: string): Promise<void> {
    await this.#request("DELETE", `/git/refs/heads/${branch}`);
  }

  runUrl(run: number): string {
    const { server, repository } = this.#options;
    return `${server}/${repository}/actions/runs/${run}`;
  }
}

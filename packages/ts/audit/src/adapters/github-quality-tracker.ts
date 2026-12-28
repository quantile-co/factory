// The QualityTracker on GitHub's REST API, called with the job's token.
// GitHub Actions opens the tracking issue, so the search for it reads only
// the issues github-actions[bot] created.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { QualityTracker } from "../services/quality-tracker.ts";
import { type Finding, isSeverity } from "../types/finding.ts";
import {
  type IssueState,
  isTrackingIssue,
  type TrackingIssue,
} from "../types/tracking-issue.ts";

export interface GitHubQualityOptions {
  /** GitHub's REST API origin. */
  readonly api: string;
  /** The job's token. */
  readonly token: string;
  /** `owner/name`. */
  readonly repository: string;
}

const nextLink = /<(?<next>[^>]+)>;\s*rel="next"/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const unexpected = (): AppError =>
  new AppError("upstream", "Unexpected GitHub Code Quality finding");

const isLine = (value: unknown): value is number | null | undefined =>
  value === undefined || value === null || Number.isSafeInteger(value);

// A finding as GitHub lists it, or a failure: Audit reports nothing from a
// list it does not understand.
function finding(item: unknown): Finding {
  const rule = isRecord(item) ? item.rule : undefined;
  const location = isRecord(item) ? item.location : undefined;
  if (!isRecord(item) || !isRecord(rule) || !isRecord(location))
    throw unexpected();
  const { number } = item;
  const { severity } = rule;
  const { path, start_line: line } = location;
  if (
    !Number.isSafeInteger(number) ||
    !isSeverity(severity) ||
    typeof path !== "string" ||
    !isLine(line)
  )
    throw unexpected();
  return {
    // Checked above: a safe integer.
    number: number as number,
    severity,
    path,
    line: line ?? undefined,
  };
}

export class GitHubQualityTracker implements QualityTracker {
  readonly #token: string;
  readonly #base: string;

  constructor({ api, token, repository }: GitHubQualityOptions) {
    if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || token === "")
      throw new AppError(
        "invalid",
        "Set GITHUB_REPOSITORY (owner/repo) and GH_TOKEN",
      );
    this.#token = token;
    this.#base = `${api.replace(/\/$/u, "")}/repos/${repository}`;
  }

  async #send(
    url: Readonly<URL>,
    method: string,
    body?: object,
  ): Promise<Response> {
    // A next-page link names GitHub's own API or nothing Audit follows.
    if (url.origin !== new URL(this.#base).origin)
      throw new AppError("upstream", "Unexpected GitHub pagination URL");
    const response = await fetch(url, {
      method,
      redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.#token}`,
        "content-type": "application/json",
        "x-github-api-version": "2026-03-10",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
      throw new AppError(
        "upstream",
        `GitHub API ${method} ${url.pathname} failed (HTTP ${response.status})`,
      );
    return response;
  }

  // Every item of the list at `path`, a page at a time.
  async *#list(path: string): AsyncGenerator {
    let url: URL | undefined = new URL(this.#base + path);
    while (url !== undefined) {
      const response = await this.#send(url, "GET");
      const page: unknown = await response.json();
      if (!Array.isArray(page))
        throw new AppError(
          "upstream",
          `Expected a GitHub list from ${url.pathname}`,
        );
      yield* page;
      const next = nextLink.exec(response.headers.get("link") ?? "")?.groups
        ?.next;
      url = next === undefined ? undefined : new URL(next, url);
    }
  }

  async findings(): Promise<Finding[]> {
    const findings: Finding[] = [];
    for await (const item of this.#list(
      "/code-quality/findings?state=open&per_page=100",
    ))
      findings.push(finding(item));
    return findings;
  }

  async issue(): Promise<TrackingIssue | undefined> {
    for await (const item of this.#list(
      "/issues?state=all&per_page=100&creator=github-actions%5Bbot%5D",
    )) {
      if (
        !isRecord(item) ||
        item.pull_request !== undefined ||
        typeof item.body !== "string" ||
        !isTrackingIssue(item.body)
      )
        continue;
      if (
        !Number.isSafeInteger(item.number) ||
        (item.state !== "open" && item.state !== "closed")
      )
        throw new AppError("upstream", "Unexpected GitHub issue");
      // Checked above: a safe integer.
      return {
        number: item.number as number,
        body: item.body,
        state: item.state,
      };
    }
    return undefined;
  }

  async create(title: string, body: string): Promise<void> {
    await this.#send(new URL(`${this.#base}/issues`), "POST", { title, body });
  }

  async update(number: number, body: string, state: IssueState): Promise<void> {
    await this.#send(new URL(`${this.#base}/issues/${number}`), "PATCH", {
      body,
      state,
    });
  }
}

const marker = "<!-- code-quality-tracker -->";
const title = "Code Quality findings";
const severities = ["error", "warning", "note", "none"];

interface Finding {
  readonly number: number;
  readonly rule: { readonly severity: string };
  readonly location: { readonly path: string; readonly start_line?: number };
}

interface Issue {
  number: number;
  body: string | null;
  state: "open" | "closed";
  pull_request?: object;
}

function renderIssue(findings: readonly Finding[], dashboard: string): string {
  const lines = [
    marker,
    "",
    `Open Standard findings: **${findings.length}**. [View in Security and quality](${dashboard}).`,
    "",
  ];
  for (const { number, rule, location } of findings.slice(0, 50)) {
    const path = location.path
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("@", "&#64;")
      .replace(/[\r\n]/g, " ");
    lines.push(
      `- Finding ${number} — **${rule.severity}** — <code>${path}:${location.start_line ?? "?"}</code>`,
    );
  }
  if (findings.length > 50)
    lines.push(
      "",
      "Showing the first 50. See Standard findings for the full list.",
    );
  return lines.join("\n").trimEnd();
}

export async function syncCodeQuality({
  repository,
  token,
  apiUrl = "https://api.github.com",
  serverUrl = "https://github.com",
  request = fetch,
}: {
  readonly repository: string;
  readonly token: string;
  readonly apiUrl?: string;
  readonly serverUrl?: string;
  readonly request?: typeof fetch;
}): Promise<"created" | "updated" | "closed" | "reopened" | "unchanged"> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !token)
    throw new Error("Set GITHUB_REPOSITORY (owner/repo) and GH_TOKEN");

  const base = `${apiUrl.replace(/\/$/, "")}/repos/${repository}`;
  const origin = new URL(base).origin;
  async function send(url: URL, method = "GET", body?: object) {
    if (url.origin !== origin)
      throw new Error("Unexpected GitHub pagination URL");
    const response = await request(url, {
      method,
      redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-github-api-version": "2026-03-10",
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        `GitHub API ${method} ${url.pathname} failed (HTTP ${response.status})`,
      );
    return response;
  }

  async function* list<T>(path: string) {
    let url: URL | undefined = new URL(base + path);
    while (url) {
      const response = await send(url);
      const page: unknown = await response.json();
      if (!Array.isArray(page))
        throw new Error(`Expected a GitHub list from ${url.pathname}`);
      // Each caller names the documented item type of the list it requests.
      yield* page as T[];
      const next = response.headers
        .get("link")
        ?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
      url = next === undefined ? undefined : new URL(next, url);
    }
  }

  const findings: Finding[] = [];
  for await (const finding of list<Finding>(
    "/code-quality/findings?state=open&per_page=100",
  )) {
    if (
      !Number.isSafeInteger(finding?.number) ||
      !severities.includes(finding.rule?.severity) ||
      typeof finding.location?.path !== "string" ||
      (finding.location.start_line != null &&
        !Number.isSafeInteger(finding.location.start_line))
    )
      throw new Error("Unexpected GitHub Code Quality finding");
    findings.push(finding);
  }
  findings.sort((a, b) => a.number - b.number);

  const body = renderIssue(
    findings,
    `${serverUrl.replace(/\/$/, "")}/${repository}/security`,
  );
  const state = findings.length ? "open" : "closed";
  const issues = `${base}/issues`;
  for await (const issue of list<Issue>(
    "/issues?state=all&per_page=100&creator=github-actions%5Bbot%5D",
  )) {
    if (
      issue.pull_request !== undefined ||
      issue.body?.startsWith(marker) !== true
    )
      continue;
    if (issue.body === body && issue.state === state) return "unchanged";
    await send(new URL(`${issues}/${issue.number}`), "PATCH", { body, state });
    if (issue.state === state) return "updated";
    return state === "closed" ? "closed" : "reopened";
  }
  if (!findings.length) return "unchanged";
  await send(new URL(issues), "POST", { title, body });
  return "created";
}

/** This job's GitHub OIDC token, for `audience` if given. */
export async function oidcToken(
  env: NodeJS.ProcessEnv,
  audience?: string,
): Promise<string> {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "";
  const token = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? "";
  if (url === "" || token === "")
    throw new Error("This job has no GitHub OIDC token");
  const request = new URL(url);
  if (audience !== undefined) request.searchParams.set("audience", audience);
  const response = await fetch(request, {
    headers: { Authorization: `bearer ${token}` },
  });
  if (!response.ok)
    throw new Error(`GitHub OIDC token request failed (${response.status})`);
  // GitHub's OIDC token endpoint documents this shape; the value is checked.
  const { value } = (await response.json()) as { value?: string };
  if (value === undefined || value === "")
    throw new Error("GitHub returned no OIDC token");
  return value;
}

/** Fail unless `sha` carries a verified signature and has passed All. */
export async function requireSignedCommit(
  env: NodeJS.ProcessEnv,
  repository: string,
  sha: string,
): Promise<void> {
  const api = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}/commits/${sha}`;
  const get = async (url: string) => {
    const response = await fetch(url, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${env.GH_TOKEN ?? ""}`,
      },
    });
    if (!response.ok)
      throw new Error(`GitHub returned ${response.status} for ${url}`);
    // GitHub's REST API documents both shapes; the checks below read them.
    return (await response.json()) as {
      commit?: { verification?: { verified?: boolean } };
      check_runs?: Array<{ conclusion?: string }>;
    };
  };
  if ((await get(api)).commit?.verification?.verified !== true)
    throw new Error(`${sha} is not a verified signed commit`);
  const runs = await get(`${api}/check-runs?check_name=All&status=completed`);
  if (!(runs.check_runs ?? []).some((run) => run.conclusion === "success"))
    throw new Error(`${sha} has not passed All`);
}

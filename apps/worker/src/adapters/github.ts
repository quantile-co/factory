// GitHub Actions, the job host: the job's OIDC identity, the commit facts
// Push checks before it publishes, and how an entry point exits. Only feature
// entry points call it; tasks never see the OIDC request.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../types.ts";

/** This job's GitHub OIDC token, for `audience` if given. */
async function oidcToken(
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

/** The job's GitHub OIDC identity, from the Actions token request in `env`. */
export function githubIdentity(env: NodeJS.ProcessEnv): Identity {
  return { token: async (audience) => oidcToken(env, audience) };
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

/**
 * Run an entry point's `main`, cancelling it on SIGINT or SIGTERM, and exit
 * with its failure's code: 130 when cancelled, a command's own exit code, or 1.
 */
export async function runEntryPoint(
  main: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const abort = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const)
    process.once(name, () => abort.abort());
  try {
    await main(abort.signal);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    // Any thrown value may carry an exit code; the check below reads it.
    const code = (error as { exitCode?: unknown }).exitCode;
    process.exitCode = abort.signal.aborted
      ? 130
      : typeof code === "number"
        ? code
        : 1;
  }
}

/** Run `use` with a private directory under the job's temporary directory, removed after. */
export async function withWork<T>(
  env: NodeJS.ProcessEnv,
  use: (work: string) => T | Promise<T>,
): Promise<T> {
  const work = mkdtempSync(
    join(env.RUNNER_TEMP ?? tmpdir(), "quantile-factory-"),
  );
  try {
    return await use(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

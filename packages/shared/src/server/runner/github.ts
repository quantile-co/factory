// GitHub Actions, the job host: who the job is, its OIDC tokens, its outputs,
// summary and log masking, the commit facts Push checks before it publishes,
// and how an entry point exits. Worker's index.ts passes it the job's
// environment; nothing here reads process.env.
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Identity } from "./types.ts";

function required(env: Readonly<NodeJS.ProcessEnv>, name: string): string {
  const value = env[name] ?? "";
  if (value === "") throw new Error(`Missing ${name}`);
  return value;
}

/** This job's GitHub OIDC token, for `audience` if given. */
async function oidcToken(
  env: Readonly<NodeJS.ProcessEnv>,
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

/** The job's identity from GitHub's variables in `env`, checked once. */
export function githubIdentity(env: Readonly<NodeJS.ProcessEnv>): Identity {
  const repository = required(env, "GITHUB_REPOSITORY");
  const owner = required(env, "GITHUB_REPOSITORY_OWNER");
  const run = required(env, "GITHUB_RUN_ID");
  const commit = required(env, "GITHUB_SHA");
  const workflow = /\/\.github\/workflows\/([\w.-]+)\.ya?ml@/.exec(
    required(env, "GITHUB_WORKFLOW_REF"),
  )?.[1];
  if (
    !/^[\w-]+\/[\w.-]+$/.test(repository) ||
    !repository.startsWith(`${owner}/`) ||
    !/^[0-9]+$/.test(run) ||
    !/^[0-9a-f]{40}$/.test(commit) ||
    workflow === undefined
  )
    throw new Error("Invalid GitHub job identity");
  return {
    repository,
    owner,
    run,
    commit,
    workflow,
    workspace: required(env, "GITHUB_WORKSPACE"),
    token: async (audience) => oidcToken(env, audience),
  };
}

/** Job outputs, the job summary and log masking, through GitHub's files and commands. */
export function githubHost(env: Readonly<NodeJS.ProcessEnv>): {
  output: (name: string, value: string) => void;
  summary: (markdown: string) => void;
  mask: (secret: string) => void;
} {
  return {
    output: (name, value) =>
      appendFileSync(required(env, "GITHUB_OUTPUT"), `${name}=${value}\n`),
    summary: (markdown) =>
      appendFileSync(required(env, "GITHUB_STEP_SUMMARY"), markdown),
    mask: (secret) => {
      if (env.GITHUB_ACTIONS === "true") console.log(`::add-mask::${secret}`);
    },
  };
}

/** Fail unless `commit` carries a verified signature and has passed All. */
export async function requireSignedCommit(
  api: string,
  token: string,
  repository: string,
  commit: string,
): Promise<void> {
  const url = `${api}/repos/${repository}/commits/${commit}`;
  const get = async (target: string) => {
    const response = await fetch(target, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok)
      throw new Error(`GitHub returned ${response.status} for ${target}`);
    // GitHub's REST API documents both shapes; the checks below read them.
    return (await response.json()) as {
      commit?: { verification?: { verified?: boolean } };
      check_runs?: Array<{ conclusion?: string }>;
    };
  };
  if ((await get(url)).commit?.verification?.verified !== true)
    throw new Error(`${commit} is not a verified signed commit`);
  const runs = await get(`${url}/check-runs?check_name=All&status=completed`);
  if (!(runs.check_runs ?? []).some((run) => run.conclusion === "success"))
    throw new Error(`${commit} has not passed All`);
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

/** Run `use` with a private directory under `parent`, removed after. */
export async function withWork<T>(
  parent: string,
  use: (work: string) => T | Promise<T>,
): Promise<T> {
  const work = mkdtempSync(join(parent, "quantile-factory-"));
  try {
    return await use(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

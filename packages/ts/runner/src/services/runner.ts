// What every job needs from where it runs: who it is, a private work
// directory, a way to run commands with hooks around them, logins to the
// runner provider, and the job host's outputs.
import type { Execute } from "../types/execution.ts";
import type { Hook } from "../types/hook.ts";
import type { Identity } from "../types/identity.ts";
import type { Login } from "../types/login.ts";

export interface Runner {
  readonly identity: Identity;
  /** This job's private directory, removed when the job ends. */
  readonly work: string;
  /** Run a command with the job's environment, never its OIDC request. */
  readonly execute: Execute;
  /** Set up `hooks` in order, run `job` with their environment, tear down in reverse. */
  readonly run: <T>(
    hooks: readonly Hook[],
    job: (env: NodeJS.ProcessEnv) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  /** `pnpm run <name>` with `env`; fails with its exit code. */
  readonly script: (
    name: string,
    env: Readonly<NodeJS.ProcessEnv>,
    signal?: AbortSignal,
  ) => Promise<void>;
  /** Act with what `audience`'s trust relationship grants this job's OIDC token. */
  readonly login: (audience: string) => Promise<Login>;
  /** Set a job output. */
  readonly output: (name: string, value: string) => void;
  /** Append Markdown to the job summary. */
  readonly summary: (markdown: string) => void;
  /** Keep `secret` out of the job log. */
  readonly mask: (secret: string) => void;
}

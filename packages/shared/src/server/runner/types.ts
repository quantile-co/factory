// What every job needs from where it runs: who it is, a private work
// directory, a way to run commands with hooks around them, logins to the
// runner provider, and the job host's outputs. github.ts and namespace.ts
// supply the pieces and runner.ts assembles them; the stores beside this
// directory import only this file.

/** Who this job is, from the job host, checked once when the job starts. */
export interface Identity {
  /** `owner/name`. */
  readonly repository: string;
  readonly owner: string;
  /** The workflow run's ID. */
  readonly run: string;
  /** The commit the workflow runs for. */
  readonly commit: string;
  /** The workflow file's name without `.yaml`, such as `check`. */
  readonly workflow: string;
  /** The checkout's directory. */
  readonly workspace: string;
  /** A short-lived OIDC token for `audience`, or the host's default audience. */
  readonly token: (audience?: string) => Promise<string>;
}

/** How a command runs. */
export interface Execution {
  readonly input?: string;
  /** Working directory; defaults to this process's. */
  readonly cwd?: string;
  readonly logFile?: string;
  readonly append?: boolean;
  readonly signal?: AbortSignal;
  /** Forward diagnostics to this process's stderr when there is no log file. */
  readonly inheritStderr?: boolean;
}
/** Run `program` and return its trimmed stdout; throws a CommandFailure. */
export type Execute = (
  program: string,
  args: readonly string[],
  execution?: Execution,
) => Promise<string>;

/** A provider CLI such as nsc, run synchronously, as `keychain` if given. */
export type Command = (args: readonly string[], keychain?: string) => string;

/** What a login grants: a keychain stores act with and the provider's secrets. */
export interface Login {
  readonly keychain: string;
  /** A secret the provider stores, such as the cache signing key. */
  readonly reveal: (object: string) => string;
}

/**
 * Something a job's script needs around it, such as a cache proxy: setup
 * returns what to add to the script's environment and how to tear it down.
 */
export interface Hook {
  readonly setup: (
    env: Readonly<NodeJS.ProcessEnv>,
    signal?: AbortSignal,
  ) => Promise<{
    readonly env?: NodeJS.ProcessEnv;
    readonly teardown?: () => Promise<void>;
  }>;
}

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

/** A failed command, with the exit code the job exits with. */
export class CommandFailure extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

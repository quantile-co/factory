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

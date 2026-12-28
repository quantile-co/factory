// Runs a tool in the repository: a check's linter, a test runner, a
// build step. A tool that is not installed throws ToolNotInstalled.

export interface ToolOptions {
  /** Variables to add; an undefined value removes the variable. */
  readonly env?: NodeJS.ProcessEnv;
  /** Directory to run in; defaults to the repository root. */
  readonly cwd?: string;
}

/** How a tool ended and what it wrote to stdout. */
export interface Captured {
  readonly status: number;
  readonly stdout: string;
}

export interface Tool {
  /** Throws a CommandFailure with the tool's exit code when it fails. */
  readonly run: (
    command: string,
    args: readonly string[],
    options?: ToolOptions,
  ) => void;
  /** Like run, and also returns what the tool wrote to stdout. */
  readonly read: (
    command: string,
    args: readonly string[],
    options?: ToolOptions,
  ) => string;
  /** Runs the tool without showing its stdout or failing on its status. */
  readonly capture: (
    command: string,
    args: readonly string[],
    options?: ToolOptions,
  ) => Captured;
}

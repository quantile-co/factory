// The Runner that spawns processes. The job host supplies the identity and
// its outputs, the runner provider supplies login; this runs commands, the
// job's script and the hooks around it. Commands never see the job's OIDC
// request.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { constants } from "node:os";
import type { Runner } from "../services/runner.ts";
import { CommandFailure } from "../types/command-failure.ts";
import type { Execute, Execution } from "../types/execution.ts";
import type { Hook } from "../types/hook.ts";
import type { Identity } from "../types/identity.ts";
import type { Login } from "../types/login.ts";

/** `environment` without the job's OIDC request, which only Worker uses. */
function commandEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const result = { ...environment };
  delete result.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete result.ACTIONS_ID_TOKEN_REQUEST_URL;
  return result;
}

/** A closed process's exit status, the way a shell reports it. */
function exitStatus(
  code: number | null,
  signal: NodeJS.Signals | null,
  cancelled: boolean,
  failed: boolean,
): number {
  if (code !== null && code > 0) return code;
  if (signal) return 128 + constants.signals[signal];
  if (cancelled) return 130;
  return failed ? 1 : 0;
}

// skopeo's login and copy take credentials as arguments, so a failure names
// only the subcommand.
function commandName(program: string, args: readonly string[]): string {
  return program.endsWith("skopeo") &&
    (args[0] === "login" || args[0] === "copy")
    ? `skopeo ${args[0]}`
    : program;
}

// A separate process group owns descendants of wrappers such as pnpm, too.
const grouped = process.platform !== "win32";

function openLog(execution: Execution): number | undefined {
  if (execution.logFile === undefined) return undefined;
  return openSync(
    execution.logFile,
    execution.append === true ? "a" : "w",
    0o600,
  );
}

/** One spawned command, from its start to the status it closes with. */
class Spawned {
  readonly #name: string;
  readonly #child: ChildProcess;
  readonly #fd: number | undefined;
  readonly #output: Buffer[] = [];
  #cancelled = false;
  #failed = false;
  #killTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    program: string,
    args: readonly string[],
    environment: Readonly<NodeJS.ProcessEnv>,
    execution: Execution,
  ) {
    this.#name = commandName(program, args);
    this.#fd = openLog(execution);
    const errors =
      this.#fd ?? (execution.inheritStderr === true ? "inherit" : "pipe");
    this.#child = spawn(program, [...args], {
      env: environment,
      cwd: execution.cwd,
      detached: grouped,
      stdio: [
        execution.input === undefined ? "ignore" : "pipe",
        this.#fd ?? "pipe",
        errors,
      ],
    });
    const fail = (): void => {
      this.#failed = true;
    };
    this.#child.stdout?.on("data", (data: Buffer) => this.#output.push(data));
    // Diagnostics from unlogged commands are deliberately not forwarded.
    this.#child.stderr?.resume();
    this.#child.stdin?.on("error", fail);
    if (execution.input !== undefined) this.#child.stdin?.end(execution.input);
    // Spawn/abort errors must not settle the command before the process closes.
    this.#child.on("error", fail);
  }

  #terminate(signal: NodeJS.Signals): void {
    const { pid } = this.#child;
    if (pid === undefined) return;
    try {
      if (grouped) process.kill(-pid, signal);
      else this.#child.kill(signal);
    } catch (error) {
      // process.kill throws only Node system errors, which carry a code.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }

  readonly #cancel = (): void => {
    this.#cancelled = true;
    this.#terminate("SIGTERM");
    this.#killTimer = setTimeout(() => {
      this.#terminate("SIGKILL");
    }, 5_000);
    this.#killTimer.unref();
  };

  /** The command's trimmed stdout once it closed; throws a CommandFailure. */
  #close(code: number | null, signal: NodeJS.Signals | null): string {
    if (this.#killTimer) clearTimeout(this.#killTimer);
    if (this.#cancelled) this.#terminate("SIGKILL");
    if (this.#fd !== undefined) closeSync(this.#fd);
    const status = exitStatus(code, signal, this.#cancelled, this.#failed);
    if (status === 0)
      return Buffer.concat(this.#output).toString("utf8").trim();
    throw new CommandFailure(
      status,
      this.#cancelled ? "Command cancelled" : `${this.#name} failed`,
    );
  }

  /** The command's trimmed stdout; aborting `signal` stops its process group. */
  async output(signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", this.#cancel, { once: true });
      this.#child.on("close", (code, killedBy) => {
        signal?.removeEventListener("abort", this.#cancel);
        try {
          resolve(this.#close(code, killedBy));
        } catch (error) {
          reject(error);
        }
      });
    });
  }
}

/** Run commands with exactly `environment`; they inherit nothing else. */
export function processExecute(environment: NodeJS.ProcessEnv): Execute {
  return async (program, args, execution = {}) => {
    if (execution.signal?.aborted === true)
      throw new CommandFailure(130, "Command cancelled");
    return new Spawned(program, args, environment, execution).output(
      execution.signal,
    );
  };
}

export interface RunnerOptions {
  readonly identity: Identity;
  readonly work: string;
  /** The job's environment, which commands and the script start from. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly login: (audience: string) => Promise<Login>;
  readonly output: (name: string, value: string) => void;
  readonly summary: (markdown: string) => void;
  readonly mask: (secret: string) => void;
}

export class ProcessRunner implements Runner {
  readonly identity: Identity;
  readonly work: string;
  readonly execute: Execute;
  readonly login: (audience: string) => Promise<Login>;
  readonly output: (name: string, value: string) => void;
  readonly summary: (markdown: string) => void;
  readonly mask: (secret: string) => void;
  readonly #base: NodeJS.ProcessEnv;

  constructor(options: RunnerOptions) {
    this.#base = commandEnvironment(options.environment);
    this.identity = options.identity;
    this.work = options.work;
    this.execute = processExecute(this.#base);
    this.login = options.login;
    this.output = options.output;
    this.summary = options.summary;
    this.mask = options.mask;
  }

  async run<T>(
    hooks: readonly Hook[],
    job: (env: NodeJS.ProcessEnv) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const env = { ...this.#base };
    const teardowns: (() => Promise<void>)[] = [];
    try {
      for (const hook of hooks) {
        const set = await hook.setup(env, signal);
        Object.assign(env, set.env);
        if (set.teardown !== undefined) teardowns.push(set.teardown);
      }
      return await job(env);
    } finally {
      for (const teardown of teardowns.reverse()) await teardown();
    }
  }

  async script(
    name: string,
    env: Readonly<NodeJS.ProcessEnv>,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = spawn("pnpm", ["run", name], {
        env: commandEnvironment(env),
        stdio: "inherit",
        signal,
      });
      let failure: Error | undefined;
      child.on("error", (error) => {
        failure = error;
      });
      child.on("close", (code) => {
        if (code === 0 && failure === undefined) resolve();
        else reject(failure ?? new CommandFailure(code ?? 1, `${name} failed`));
      });
    });
  }
}

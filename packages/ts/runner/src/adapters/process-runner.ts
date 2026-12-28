// The Runner that spawns processes. The job host supplies the identity and
// its outputs, the runner provider supplies login; this runs commands, the
// job's script and the hooks around it. Commands never see the job's OIDC
// request.
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { constants } from "node:os";
import type { Runner } from "../services/runner.ts";
import { CommandFailure } from "../types/command-failure.ts";
import type { Execute } from "../types/execution.ts";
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

/** Run commands with exactly `environment`; they inherit nothing else. */
export function processExecute(environment: NodeJS.ProcessEnv): Execute {
  return async (program, args, options = {}) =>
    new Promise((resolve, reject) => {
      if (options.signal?.aborted === true) {
        reject(new CommandFailure(130, "Command cancelled"));
        return;
      }
      const fd =
        options.logFile === undefined
          ? undefined
          : openSync(
              options.logFile,
              options.append === true ? "a" : "w",
              0o600,
            );
      // A separate process group owns descendants of wrappers such as pnpm, too.
      const grouped = process.platform !== "win32";
      const child = spawn(program, [...args], {
        env: environment,
        cwd: options.cwd,
        detached: grouped,
        stdio: [
          options.input === undefined ? "ignore" : "pipe",
          fd ?? "pipe",
          fd ?? (options.inheritStderr === true ? "inherit" : "pipe"),
        ],
      });
      let cancelled = false;
      let failedToSpawn = false;
      let failedToWriteInput = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const terminate = (signal: NodeJS.Signals) => {
        if (child.pid === undefined) return;
        try {
          if (grouped) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch (error) {
          // process.kill throws only Node system errors, which carry a code.
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      const cancel = () => {
        cancelled = true;
        terminate("SIGTERM");
        killTimer = setTimeout(() => terminate("SIGKILL"), 5_000);
        killTimer.unref();
      };
      options.signal?.addEventListener("abort", cancel, { once: true });
      const output: Buffer[] = [];
      child.stdout?.on("data", (data: Buffer) => output.push(data));
      // Diagnostics from unlogged commands are deliberately not forwarded.
      child.stderr?.resume();
      child.stdin?.on("error", () => {
        failedToWriteInput = true;
      });
      if (options.input !== undefined) child.stdin?.end(options.input);
      // Spawn/abort errors must not settle the command before the process closes.
      child.on("error", () => {
        failedToSpawn = true;
      });
      child.on("close", (code, signal) => {
        options.signal?.removeEventListener("abort", cancel);
        if (killTimer) clearTimeout(killTimer);
        if (cancelled) terminate("SIGKILL");
        if (fd !== undefined) closeSync(fd);
        const status =
          code !== null && code > 0
            ? code
            : signal
              ? 128 + constants.signals[signal]
              : cancelled
                ? 130
                : failedToSpawn || failedToWriteInput
                  ? 1
                  : 0;
        if (status === 0)
          resolve(Buffer.concat(output).toString("utf8").trim());
        else {
          const command =
            program.endsWith("skopeo") &&
            (args[0] === "login" || args[0] === "copy")
              ? `skopeo ${args[0]}`
              : program;
          reject(
            new CommandFailure(
              status,
              cancelled ? "Command cancelled" : `${command} failed`,
            ),
          );
        }
      });
    });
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

import { spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { isAbsolute, join } from "node:path";

export { type BuildOptions, build, type Daemon } from "./build.ts";
export { syncCodeQuality } from "./code-quality.ts";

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
export type Execute = (
  program: string,
  args: readonly string[],
  execution?: Execution,
) => Promise<string>;
export class CommandFailure extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

// The caller supplies the process environment; commands inherit nothing else.
export function processRunner(environment: NodeJS.ProcessEnv): Execute {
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
            program === "skopeo" && (args[0] === "login" || args[0] === "copy")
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

export async function publishNixCache(
  options: {
    readonly scratchDirectory: string;
    readonly privateKey: string;
    readonly publicKey: string;
    readonly signal?: AbortSignal;
  },
  execute: Execute,
): Promise<void> {
  if (!isAbsolute(options.scratchDirectory))
    throw new Error("Runner scratch directory must be absolute");
  if (!options.privateKey.trim() || !options.publicKey.trim())
    throw new Error("Missing Nix cache signing keys");
  const publicKey = await execute("nix", ["key", "convert-secret-to-public"], {
    input: `${options.privateKey.trim()}\n`,
    signal: options.signal,
  });
  if (publicKey.trim() !== options.publicKey.trim())
    throw new Error("Nix cache signing keys do not match");
  // Include volume restores, not only paths created during the current job.
  const paths = await execute("nix", ["path-info", "--all"], {
    signal: options.signal,
  });
  if (!paths) return;
  const directory = mkdtempSync(join(options.scratchDirectory, "nix-cache-"));
  try {
    const keyFile = join(directory, "secret.key");
    writeFileSync(keyFile, `${options.privateKey.trim()}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    const destination = new URL("http://127.0.0.1:18765");
    destination.searchParams.set("secret-key", keyFile);
    await execute("nix", ["copy", "--stdin", "--to", destination.href], {
      input: `${paths}\n`,
      signal: options.signal,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

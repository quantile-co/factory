// The Tool that spawns processes in the repository. A tool reads the
// terminal and writes its own diagnostics; captured output is also shown.
import { spawnSync } from "node:child_process";
import type { Captured, Tool, ToolOptions } from "../services/tool.ts";
import { CommandFailure } from "../types/command-failure.ts";
import { ToolNotInstalled } from "../types/tool-not-installed.ts";

export class ProcessTool implements Tool {
  readonly #root: string;
  readonly #environment: NodeJS.ProcessEnv;

  /**
   * Tools run in `root`, the repository's root, unless told otherwise, with
   * `environment`, the command's own, plus what each check adds.
   */
  constructor(root: string, environment: NodeJS.ProcessEnv) {
    this.#root = root;
    this.#environment = environment;
  }

  #spawn(
    command: string,
    args: readonly string[],
    { env = {}, cwd = this.#root }: ToolOptions,
    capture: boolean,
  ): Captured {
    const result = spawnSync(command, args, {
      cwd,
      env: { ...this.#environment, ...env },
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
    });
    if (
      result.error !== undefined &&
      "code" in result.error &&
      result.error.code === "ENOENT"
    )
      throw new ToolNotInstalled(command);
    if (result.error !== undefined) throw result.error;
    if (result.signal !== null) {
      process.kill(process.pid, result.signal);
      throw new CommandFailure(130, `${command} was interrupted`);
    }
    return { status: result.status ?? 1, stdout: capture ? result.stdout : "" };
  }

  run(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): void {
    const { status } = this.#spawn(command, args, options, false);
    if (status !== 0) throw new CommandFailure(status, `${command} failed`);
  }

  read(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): string {
    const { status, stdout } = this.#spawn(command, args, options, true);
    if (stdout !== "") process.stdout.write(stdout);
    if (status !== 0) throw new CommandFailure(status, `${command} failed`);
    return stdout;
  }

  capture(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): Captured {
    return this.#spawn(command, args, options, true);
  }
}

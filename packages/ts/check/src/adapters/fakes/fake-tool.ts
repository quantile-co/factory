// A Tool for tests: it records each command and answers with the exit
// status and stdout the test gave that command's name.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { Captured, Tool, ToolOptions } from "../../services/tool.ts";
import { ToolNotInstalled } from "../../types/check.ts";

export interface FakeToolOptions {
  /** Exit statuses by command name; a command not named exits 0. */
  readonly status?: Readonly<Record<string, number>>;
  /** What a command writes to stdout, by command name. */
  readonly stdout?: Readonly<Record<string, string>>;
  /** Commands that are not installed. */
  readonly missing?: readonly string[];
}

export class FakeTool implements Tool {
  /** Each command with its arguments, in order. */
  readonly calls: string[][] = [];
  /** The options each command ran with, in the same order. */
  readonly options: ToolOptions[] = [];
  readonly #options: FakeToolOptions;

  constructor(options: FakeToolOptions = {}) {
    this.#options = options;
  }

  run(command: string, args: readonly string[], options?: ToolOptions): void {
    this.read(command, args, options);
  }

  read(
    command: string,
    args: readonly string[],
    options?: ToolOptions,
  ): string {
    const { status, stdout } = this.capture(command, args, options);
    if (status !== 0) throw new CommandFailure(status, `${command} failed`);
    return stdout;
  }

  capture(
    command: string,
    args: readonly string[],
    options: ToolOptions = {},
  ): Captured {
    if (this.#options.missing?.includes(command) ?? false)
      throw new ToolNotInstalled(command);
    this.calls.push([command, ...args]);
    this.options.push(options);
    return {
      status: this.#options.status?.[command] ?? 0,
      stdout: this.#options.stdout?.[command] ?? "",
    };
  }
}

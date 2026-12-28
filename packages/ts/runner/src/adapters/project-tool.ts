// Runs a tool the repository installs for itself: an npm dev dependency
// through pnpm, or a Python dev dependency through uv. A tool the project
// does not install is not installed, even when PATH has one of that name, so
// a check never passes on a version the repository did not pin.
import type { Tool } from "../services/tool.ts";
import { CommandFailure } from "../types/command-failure.ts";
import { ToolNotInstalled } from "../types/tool-not-installed.ts";

/** The repository a tool runs in, and what runs it there. */
export interface Project {
  readonly repository: {
    /** Whether the path, from the repository's root, exists. */
    readonly exists: (path: string) => boolean;
  };
  readonly tool: Tool;
}

/** What a shell exits with when it cannot find a command. */
const notFound = 127;

/** Run `runner`, and name `command`, not the runner, when it fails. */
function runAs(command: string, runner: () => void): void {
  try {
    runner();
  } catch (error) {
    if (!(error instanceof CommandFailure)) throw error;
    if (error.exitCode === notFound) throw new ToolNotInstalled(command);
    throw new CommandFailure(error.exitCode, `${command} failed`);
  }
}

/** Run a dev dependency of the root package.json from the repository root. */
export function nodeTool(
  { repository, tool }: Project,
  command: string,
  args: readonly string[],
): void {
  if (!repository.exists(`node_modules/.bin/${command}`))
    throw new ToolNotInstalled(command);
  runAs(command, () => {
    tool.run("pnpm", ["exec", command, ...args]);
  });
}

// Starts the tool from the environment's own directory of programs, which
// `uv run` would otherwise search only before the rest of PATH.
const launcher = `import os, shutil, sys
tool = shutil.which(sys.argv[1], path=os.path.dirname(sys.executable))
sys.exit(${notFound}) if tool is None else os.execv(tool, sys.argv[1:])`;

/**
 * Run a dev dependency of the uv workspace, in the workspace's environment,
 * from the repository root or from `directory`.
 */
export function pythonTool(
  { tool }: Project,
  command: string,
  args: readonly string[],
  directory?: string,
): void {
  runAs(command, () => {
    tool.run("uv", [
      "run",
      "--all-packages",
      ...(directory === undefined ? [] : ["--directory", directory]),
      "python",
      "-c",
      launcher,
      command,
      ...args,
    ]);
  });
}

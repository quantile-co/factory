// Runs a tool the repository installs for itself: an npm dev dependency
// through pnpm, or a Python dev dependency through uv. A tool the project
// does not install is not installed, even when PATH has one of that name, so
// a check never passes on a version the repository did not pin.
import type { Captured, Tool } from "../services/tool.ts";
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

/** What `command` printed, or its failure under its own name. */
function printed(command: string, { status, stdout }: Captured): string {
  if (status === notFound) throw new ToolNotInstalled(command);
  if (status !== 0) throw new CommandFailure(status, `${command} failed`);
  return stdout;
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

/** Like nodeTool, and returns what the tool printed instead of showing it. */
export function readNodeTool(
  { repository, tool }: Project,
  command: string,
  args: readonly string[],
): string {
  if (!repository.exists(`node_modules/.bin/${command}`))
    throw new ToolNotInstalled(command);
  return printed(command, tool.capture("pnpm", ["exec", command, ...args]));
}

// Starts the tool from the environment's own directory of programs, which
// `uv run` would otherwise search only before the rest of PATH.
const launcher = `import os, shutil, sys
tool = shutil.which(sys.argv[1], path=os.path.dirname(sys.executable))
sys.exit(${notFound}) if tool is None else os.execv(tool, sys.argv[1:])`;

/** Where and with what a Python dev dependency runs. */
export interface PythonRun {
  /** The folder to run in, from the root; the root itself without one. */
  readonly directory?: string;
  /** Variables the run adds to the tool's own. */
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Run a dev dependency of the uv workspace, in the workspace's environment,
 * from the repository root or from `directory`.
 */
export function pythonTool(
  { tool }: Project,
  command: string,
  args: readonly string[],
  { directory, env }: PythonRun = {},
): void {
  runAs(command, () => {
    tool.run(
      "uv",
      [
        "run",
        "--all-packages",
        ...(directory === undefined ? [] : ["--directory", directory]),
        "python",
        "-c",
        launcher,
        command,
        ...args,
      ],
      env === undefined ? {} : { env },
    );
  });
}

// Runs a module as `python -m` would, when the environment has its package.
const moduleLauncher = `import importlib.util, runpy, sys
name = sys.argv[1]
if importlib.util.find_spec(name.partition(".")[0]) is None: sys.exit(${notFound})
sys.argv = sys.argv[1:]
runpy.run_module(name, run_name="__main__", alter_sys=True)`;

const moduleArgs = (module: string, args: readonly string[]): string[] => [
  "run",
  "--all-packages",
  "python",
  "-c",
  moduleLauncher,
  module,
  ...args,
];

/** The package a module is in, which is what the environment has or lacks. */
const distribution = (module: string): string => module.split(".")[0] ?? module;

/**
 * Run a module of a Python dev dependency in the uv workspace's environment,
 * from the repository root. A module whose package the environment lacks is
 * not installed, under the package's name.
 */
export function pythonModule(
  { tool }: Project,
  module: string,
  args: readonly string[],
): void {
  runAs(distribution(module), () => {
    tool.run("uv", moduleArgs(module, args));
  });
}

/** Like pythonModule, and returns what it printed instead of showing it. */
export function readPythonModule(
  { tool }: Project,
  module: string,
  args: readonly string[],
): string {
  return printed(
    distribution(module),
    tool.capture("uv", moduleArgs(module, args)),
  );
}

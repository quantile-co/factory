// Check squared in Amp: when a tool edits a file the repository protects,
// the agent is told, in the tool's own result, that an owner must allow it.
// The edit is never blocked.
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type {
  PluginAPI,
  ToolResultEvent,
  ToolResultResult,
} from "@ampcode/plugin";
import {
  factoryConfigFile,
  isProtected,
  parseProtectedPaths,
} from "../types/protected-files.ts";

const warning = (paths: readonly string[]): string =>
  `Check squared: you changed ${paths.map((path) => `\`${path}\``).join(", ")}. These files decide how checks run, such as check configs, hooks and dependency pins. A task rarely needs to change them, and changing one to make a check pass is reward hacking; fix the code the check reports instead. Keep the change only if the task itself requires it, and tell the user why: an organization owner must allow it on GitHub before it can reach main.`;

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * What Amp's tool.result handler answers for an edit: the tool's result with
 * the warning added when it changed a protected file, and nothing otherwise.
 * Amp keeps only the last handler a plugin registers for an event, so the
 * plugin's entry file registers one tool.result handler and calls this.
 *
 * The protected paths are read on every edit so a changed config applies at
 * once. Unlike Check squared, which reads the default branch, this reads the
 * working tree; an edit to the config itself still warns. A missing or
 * invalid file adds none here, though Check squared holds every change while
 * the default branch's copy is invalid.
 */
/** The part of Amp's plugin API the warning needs. */
export interface CheckPluginHost {
  readonly system: Pick<PluginAPI["system"], "workspaceRoot">;
  readonly helpers: Pick<
    PluginAPI["helpers"],
    "filePathFromURI" | "filesModifiedByToolCall"
  >;
}

/* oxlint-disable typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI and ToolResultEvent, whose nested members are mutable. */
export function checkPlugin(
  amp: CheckPluginHost,
  read: (path: string) => string | undefined = readText,
): (event: ToolResultEvent) => ToolResultResult {
  /* oxlint-enable typescript/prefer-readonly-parameter-types */
  const root = amp.system.workspaceRoot;
  const workspace = root ? amp.helpers.filePathFromURI(root) : undefined;
  return (event) => {
    if (workspace === undefined || event.status !== "done") return undefined;
    const config = read(join(workspace, factoryConfigFile));
    const protectedPaths =
      config === undefined ? [] : (parseProtectedPaths(config) ?? []);
    const paths = (amp.helpers.filesModifiedByToolCall(event) ?? [])
      .map((uri) => relative(workspace, amp.helpers.filePathFromURI(uri)))
      .filter((path) => !path.startsWith(`..${sep}`))
      .map((path) => path.split(sep).join("/"))
      .filter((path) => isProtected(path, protectedPaths));
    if (paths.length === 0) return undefined;
    // create_file returns a string; edit_file and apply_patch return objects.
    const { output } = event;
    if (typeof output === "string")
      return { status: "done", output: `${output}\n\n${warning(paths)}` };
    if (typeof output === "object" && output !== null)
      return { status: "done", output: { ...output, warning: warning(paths) } };
    return { status: "done", output: warning(paths) };
  };
}

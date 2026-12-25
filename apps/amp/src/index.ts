// The Amp factory plugin, published as @quantile-co/factory-amp: one bundled
// file Amp runs from each repository's .amp/plugins/factory.ts.
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { PluginAPI } from "@ampcode/plugin";
import {
  factoryConfigFile,
  isCheckSquaredFile,
  parseProtectedPaths,
} from "@quantile-co/factory-shared/features/check/squared";
import { memory } from "./memory.ts";

export const description =
  "Warns the agent when an edit touches a file Check squared holds for an owner, without blocking it. In orbs with the Langfuse secret proxy, records each Amp turn in the factory project, recalls related past threads on a thread's first turn, and lets the agent search and read past threads.";

const warning = (paths: readonly string[]) =>
  `Check squared: you changed ${paths.map((path) => `\`${path}\``).join(", ")}. These files decide how checks run, such as check configs, hooks and dependency pins. A task rarely needs to change them, and changing one to make a check pass is reward hacking; fix the code the check reports instead. Keep the change only if the task itself requires it, and tell the user why: an organization owner must allow it on GitHub before it can reach main.`;

/**
 * The workspace's own protected paths, read on every edit so a changed config
 * applies at once. Unlike Check squared, which reads the default branch, this
 * reads the working tree; an edit to the config itself still warns. A missing
 * or invalid file adds none here, though Check squared holds every change
 * while the default branch's copy is invalid.
 */
function protectedPaths(workspace: string): readonly string[] {
  let text: string;
  try {
    text = readFileSync(join(workspace, factoryConfigFile), "utf8");
  } catch {
    return [];
  }
  return parseProtectedPaths(text) ?? [];
}

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
export default function factory(amp: PluginAPI): void {
  const record = memory(amp);
  const root = amp.system.workspaceRoot;
  const workspace = root ? amp.helpers.filePathFromURI(root) : undefined;
  // Amp keeps one tool.result handler per plugin, so this one serves both.
  amp.on("tool.result", (event) => {
    record(event);
    if (workspace === undefined || event.status !== "done") return;
    const extra = protectedPaths(workspace);
    const paths = (amp.helpers.filesModifiedByToolCall(event) ?? [])
      .map((uri) => relative(workspace, amp.helpers.filePathFromURI(uri)))
      .filter((path) => !path.startsWith(`..${sep}`))
      .map((path) => path.split(sep).join("/"))
      .filter((path) => isCheckSquaredFile(path, extra));
    if (paths.length === 0) return;
    // create_file returns a string; edit_file and apply_patch return objects.
    const { output } = event;
    if (typeof output === "string")
      return { status: "done", output: `${output}\n\n${warning(paths)}` };
    if (typeof output === "object" && output !== null)
      return { status: "done", output: { ...output, warning: warning(paths) } };
    return { status: "done", output: warning(paths) };
  });
}

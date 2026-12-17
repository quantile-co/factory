// The Amp factory plugin. Nix bundles this file with check.ts into
// .amp/plugins/factory.js in Factory and every downstream repository.
import { relative, sep } from "node:path";
import type { PluginAPI } from "@ampcode/plugin";
import { isRewardHackFile } from "./check.ts";

export const description =
  "Warns the agent when an edit touches a file the Reward hack check holds for an owner; never blocks the edit.";

const warning = (paths: readonly string[]) =>
  `Reward hack check: you changed ${paths.map((path) => `\`${path}\``).join(", ")}. These files decide how checks run, such as check configs, hooks and dependency pins. A task rarely needs to change them, and changing one to make a check pass is reward hacking; fix the code the check reports instead. Keep the change only if the task itself requires it, and tell the user why: an organization owner must allow it on GitHub before it can reach main.`;

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
export default function factory(amp: PluginAPI): void {
  const root = amp.system.workspaceRoot;
  if (!root) return;
  const workspace = amp.helpers.filePathFromURI(root);
  amp.on("tool.result", (event) => {
    if (event.status !== "done") return;
    const paths = (amp.helpers.filesModifiedByToolCall(event) ?? [])
      .map((uri) => relative(workspace, amp.helpers.filePathFromURI(uri)))
      .filter((path) => !path.startsWith(`..${sep}`))
      .map((path) => path.split(sep).join("/"))
      .filter(isRewardHackFile);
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

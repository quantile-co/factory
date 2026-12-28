// The Amp factory plugin, published as @quantile-co/factory-amp: one bundled
// file Amp runs from each repository's .amp/plugins/factory.ts. Like every
// app it only starts things: each domain brings its own part of the plugin.
import type { PluginAPI } from "@ampcode/plugin";
import { checkPlugin } from "@quantile-co/factory-check/amp/check-plugin.ts";
import { memoryPlugin } from "@quantile-co/factory-memory/amp/memory-plugin.ts";
import { version } from "../package.json" with { type: "json" };

export const description =
  "Warns the agent when an edit touches a file Check squared holds for an owner, without blocking it. In orbs with the Langfuse secret proxy, records each Amp turn in the factory project, recalls related past threads on a thread's first turn, and lets the agent search and read past threads.";

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Amp owns PluginAPI, whose nested members are mutable.
export default function factory(amp: PluginAPI): void {
  const record = memoryPlugin(amp, version);
  const warn = checkPlugin(amp);
  // Amp keeps one tool.result handler per plugin, so this one serves both.
  amp.on("tool.result", (event) => {
    record(event);
    return warn(event);
  });
}

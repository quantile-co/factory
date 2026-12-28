// `factory nixcache start|run`: the read-only Namespace cache reader of an
// Amp orb. `start` (re)starts it as an orb service and points Nix at it;
// `run` is that service. Only an orb has the workload identity the reader's
// token comes from, so anywhere else the command does nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { AmpOrb } from "../adapters/amp-orb.ts";
import { serve, start } from "../services/serve.ts";
import {
  type NixcacheOptions,
  parseNixcacheOptions,
} from "../types/proxy-options.ts";

/** The reader config Factory's Nix dev shell exports the path of. */
const configVariable = "QUANTILE_FACTORY_NIXCACHE_CONFIG";

// A shell command that runs this same factory command, compiled or not.
function self(args: readonly string[]): string {
  const compiled = process.argv[1]?.startsWith("/$bunfs/") ?? false;
  const words = compiled
    ? [process.execPath, ...args]
    : [process.execPath, ...process.execArgv, process.argv[1] ?? "", ...args];
  return words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
}

// XDG base directories, where an empty value means unset.
function base(variable: string, fallback: string): string {
  const value = process.env[variable];
  return value === undefined || value === ""
    ? join(process.env.HOME ?? "", fallback)
    : value;
}

function readOptions(path: string): NixcacheOptions {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `Cannot read the Namespace cache reader config ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return parseNixcacheOptions(text, path, {
    configHome: base("XDG_CONFIG_HOME", ".config"),
    cacheHome: base("XDG_CACHE_HOME", ".cache"),
  });
}

export const nixcacheCommand: Command = new Command("nixcache")
  .description(
    "In an Amp orb: start the read-only Namespace cache reader, or run it as the orb service.",
  )
  .argument("<action>", "start or run", (value: string) => {
    if (value !== "start" && value !== "run")
      throw new InvalidArgumentError("expected start or run");
    return value;
  })
  .requiredOption(
    "--config <path>",
    `the reader config Nix wrote; defaults to $${configVariable}`,
    process.env[configVariable],
  )
  .action(async (action: string, options: { readonly config: string }) => {
    // The reader runs only in an Amp orb, which grants its identity.
    if (process.env.AMP_ORB !== "1") return;
    const reader = readOptions(options.config);
    const orb = new AmpOrb(reader, process.env);
    if (action === "start")
      start(
        orb,
        reader,
        `exec ${self(["nixcache", "run", "--config", options.config])}`,
      );
    else process.exitCode = await serve(orb);
  });

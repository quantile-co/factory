// `factory files write|check --manifest <path>`: copy or seed the managed
// files a manifest lists, or check them. `write` works in the directory it
// runs in, as the dev shell's hook does; `check` uses the repository's root.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { Command, InvalidArgumentError } from "commander";
import { NodeWorkspace } from "../adapters/node-workspace.ts";
import { check } from "../services/check.ts";
import { write } from "../services/write.ts";
import { type Manifest, parseManifest } from "../types/manifest.ts";

/**
 * The managed-file manifest Factory's Nix dev shell exports; outside it a
 * repository has no managed files.
 */
const manifestVariable = "QUANTILE_FACTORY_FILES";

function readManifest(path: string): Manifest {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new AppError(
      "invalid",
      `Cannot read the managed-file manifest ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return parseManifest(text, path);
}

/**
 * Checks the managed files of the repository at a root against the manifest
 * the dev shell names; undefined outside the dev shell. The factory command
 * gives this to `factory check` for its files check.
 */
export function managedFiles(): ((root: string) => void) | undefined {
  const manifest = process.env[manifestVariable];
  if (manifest === undefined || manifest === "") return undefined;
  return (root) => {
    check(new NodeWorkspace(root), readManifest(manifest));
  };
}

export const filesCommand: Command = new Command("files")
  .description(
    "Copy or seed the managed files a manifest lists, or check them.",
  )
  .argument("<action>", "write or check", (value: string) => {
    if (value !== "write" && value !== "check")
      throw new InvalidArgumentError("expected write or check");
    return value;
  })
  .requiredOption(
    "--manifest <path>",
    `the manifest Nix wrote; defaults to $${manifestVariable}`,
    process.env[manifestVariable],
  )
  .action((action: string, options: { readonly manifest: string }) => {
    const manifest = readManifest(options.manifest);
    if (action === "write") write(new NodeWorkspace(process.cwd()), manifest);
    else
      check(
        new NodeWorkspace(
          execFileSync("git", ["rev-parse", "--show-toplevel"], {
            encoding: "utf8",
          }).trim(),
        ),
        manifest,
      );
  });

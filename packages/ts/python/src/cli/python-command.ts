// `factory python rules [--check]`: write the lists Import Linter and Ruff
// need from the repository's Python packages, or check that they are up to
// date. It works on the repository the command runs in.
import { spawnSync } from "node:child_process";
import { Command } from "commander";
import { NodePackageFinder } from "../adapters/node-package-finder.ts";
import { TomlSettingsWriter } from "../adapters/toml-settings-writer.ts";
import { writeRules } from "../services/write-rules.ts";

// The root of the repository the command runs in; outside a Git work tree,
// the directory itself.
function repositoryRoot(): string {
  const { status, stdout } = spawnSync(
    "git",
    ["rev-parse", "--show-toplevel"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return status === 0 ? stdout.trim() : process.cwd();
}

function rules(root: string, check: boolean): void {
  writeRules(
    {
      finder: new NodePackageFinder(root),
      writer: new TomlSettingsWriter(root),
      log: console.log,
    },
    { check },
  );
}

/**
 * Fails when the Python rule lists of the repository at `root` are out of
 * date. The factory command gives this to `factory check` for its
 * python-rules check.
 */
export function pythonRules(root: string): void {
  rules(root, true);
}

export const pythonCommand: Command = new Command("python")
  .description("Tools for a repository's Python packages.")
  .addCommand(
    new Command("rules")
      .description(
        "Write the package lists Import Linter and Ruff need into pyproject.toml and ruff.toml.",
      )
      .option("--check", "write nothing; fail when a list is out of date")
      .action((options: { readonly check?: boolean }) => {
        rules(repositoryRoot(), options.check === true);
      }),
  );

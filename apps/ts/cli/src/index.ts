// The factory command, compiled with Bun into one binary for each kind of
// computer. Like every app it only starts things: each domain brings its own
// subcommand.
import { nixcacheCommand } from "@quantile-co/factory-caches/cli/nixcache-command.ts";
import { checkCommand } from "@quantile-co/factory-check/cli/check-command.ts";
import {
  filesCommand,
  managedFiles,
} from "@quantile-co/factory-files/cli/files-command.ts";
import {
  pythonCommand,
  pythonRules,
} from "@quantile-co/factory-python/cli/python-command.ts";
import { reportFailure } from "@quantile-co/factory-runner/adapters/exit-code.ts";
import { testCommand } from "@quantile-co/factory-test/cli/test-command.ts";
import { Command } from "commander";
import { version } from "../package.json" with { type: "json" };

try {
  await new Command("factory")
    .description("Quantile Factory's repository commands.")
    .version(version)
    // Two of check's checks belong to other domains, so they are passed in.
    .addCommand(checkCommand({ files: managedFiles(), pythonRules }))
    .addCommand(filesCommand)
    .addCommand(nixcacheCommand)
    .addCommand(pythonCommand)
    .addCommand(testCommand)
    .parseAsync();
} catch (error) {
  reportFailure(error);
}

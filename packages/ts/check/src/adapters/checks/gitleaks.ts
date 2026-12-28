// Gitleaks: no secret in the history or in the working tree's own files.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const gitleaks: RepositoryCheck = {
  name: "gitleaks",
  run: ({ repository, tool }) => {
    if (repository.shallow())
      throw new CommandFailure(
        1,
        "Gitleaks scans full history and needs an unshallow checkout",
      );
    const config = configFlag(repository, "--config", ".gitleaks.toml", true);
    tool.run("gitleaks", ["git", "--no-banner", "--redact", ...config, "."]);
    // Scan the working tree's own files too, including untracked ones, but
    // not ignored dependencies, local credentials or symlink targets.
    const snapshot = mkdtempSync(join(tmpdir(), "factory-gitleaks-"));
    try {
      for (const file of repository.files(["."], true))
        cpSync(join(repository.root, file), join(snapshot, file));
      tool.run("gitleaks", [
        "dir",
        "--no-banner",
        "--redact",
        ...config,
        snapshot,
      ]);
    } finally {
      rmSync(snapshot, { recursive: true, force: true });
    }
  },
};

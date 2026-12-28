// Ruff: Python lints.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { pythonFiles } from "../../types/check.ts";

export const ruff: RepositoryCheck = {
  name: "ruff",
  paths: pythonFiles,
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("ruff", [
        "check",
        "--no-cache",
        ...configFlag(repository, "--config", "ruff.toml"),
        "--",
        ...files,
      ]);
  },
};

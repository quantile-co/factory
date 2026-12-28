// Ruff format: Python files are formatted.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { pythonFiles } from "../../types/check.ts";

export const ruffFormat: RepositoryCheck = {
  name: "ruff-format",
  paths: pythonFiles,
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("ruff", [
        "format",
        "--check",
        "--no-cache",
        ...configFlag(repository, "--config", "ruff.toml"),
        "--",
        ...files,
      ]);
  },
};

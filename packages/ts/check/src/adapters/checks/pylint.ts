// Pylint: what Ruff can't see in Python, such as module names. It runs in
// the uv workspace, so it resolves every package's imports.
import { pythonTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const pylint: RepositoryCheck = {
  name: "pylint",
  paths: ["apps/py", "packages/py"],
  run: (project) => {
    const { repository, paths } = project;
    const directories = paths.filter((path) => repository.exists(path));
    if (directories.length > 0)
      pythonTool(project, "pylint", [
        ...configFlag(repository, "--rcfile", "pylint.toml"),
        "--recursive=y",
        "--",
        ...directories,
      ]);
  },
};

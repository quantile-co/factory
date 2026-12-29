// Vulture: unused Python code in the packages, with the settings in
// pyproject.toml. A repository without Python has none.
import { pythonTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const vulture: RepositoryCheck = {
  name: "vulture",
  paths: ["apps/py", "packages/py"],
  run: (project) => {
    const { repository, paths } = project;
    // Vulture fails on a folder that is missing, and a repository may have
    // only apps or only packages.
    const directories = paths.filter((path) => repository.exists(path));
    if (repository.exists("pyproject.toml") && directories.length > 0)
      pythonTool(project, "vulture", directories);
  },
};

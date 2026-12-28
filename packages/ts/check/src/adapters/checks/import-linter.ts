// Import Linter: Python's tiers and rings, from the contracts in
// pyproject.toml. A repository without Python has no contracts to check.
import { pythonTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const importLinter: RepositoryCheck = {
  name: "import-linter",
  run: (project) => {
    if (project.repository.exists("pyproject.toml"))
      pythonTool(project, "lint-imports", []);
  },
};

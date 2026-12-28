// Import Linter: Python's tiers and rings, from the contracts in
// pyproject.toml. A repository without Python has no contracts to check.
import type { RepositoryCheck } from "../../services/run.ts";
import { pythonTool } from "../project-tool.ts";

export const importLinter: RepositoryCheck = {
  name: "import-linter",
  run: (project) => {
    if (project.repository.exists("pyproject.toml"))
      pythonTool(project, "lint-imports", []);
  },
};

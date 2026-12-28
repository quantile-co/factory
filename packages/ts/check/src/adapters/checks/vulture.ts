// Vulture: unused Python code, in the paths pyproject.toml names. A
// repository without Python has none.
import type { RepositoryCheck } from "../../services/run.ts";
import { pythonTool } from "../project-tool.ts";

export const vulture: RepositoryCheck = {
  name: "vulture",
  run: (project) => {
    if (project.repository.exists("pyproject.toml"))
      pythonTool(project, "vulture", []);
  },
};

// Python tests: what Factory's own Python checks about a repository's tests
// that no tool has. A test imports nothing another package keeps to itself,
// a unit test loads no code that needs the database, and a unit test is not
// about an adapter. A repository without Python has no such tests.
import { pythonModule } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { ToolNotInstalled } from "@quantile-co/factory-runner/types/tool-not-installed.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const pythonTests: RepositoryCheck = {
  name: "python-tests",
  run: (project) => {
    if (!project.repository.exists("pyproject.toml")) return;
    try {
      pythonModule(project, "factory_check.cli.check_tests", []);
    } catch (error) {
      // The module's package comes with the one dev dependency.
      if (error instanceof ToolNotInstalled)
        throw new ToolNotInstalled("factory-python");
      throw error;
    }
  },
};

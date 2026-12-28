// Import Linter: Python's tiers and rings, from the contracts in
// pyproject.toml.
import type { RepositoryCheck } from "../../services/run.ts";

export const importLinter: RepositoryCheck = {
  name: "import-linter",
  run: ({ tool }) => {
    tool.run("uv", ["run", "--all-packages", "lint-imports"]);
  },
};

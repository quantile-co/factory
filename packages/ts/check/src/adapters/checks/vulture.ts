// Vulture: unused Python code, in the paths pyproject.toml names.
import type { RepositoryCheck } from "../../services/run.ts";

export const vulture: RepositoryCheck = {
  name: "vulture",
  run: ({ tool }) => {
    tool.run("uv", ["run", "--all-packages", "vulture"]);
  },
};

// Taplo format: TOML files are formatted.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const taploFormat: RepositoryCheck = {
  name: "taplo-format",
  paths: ["*.toml"],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, false);
    if (files.length > 0)
      tool.run("taplo", [
        "format",
        "--check",
        "--diff",
        ...configFlag(repository, "--config", "taplo.toml", true),
        ...files,
      ]);
  },
};

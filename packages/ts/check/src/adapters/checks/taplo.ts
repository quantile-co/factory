// Taplo: TOML files are valid.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const taplo: RepositoryCheck = {
  name: "taplo",
  paths: ["*.toml"],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, false);
    if (files.length > 0)
      tool.run("taplo", [
        "check",
        ...configFlag(repository, "--config", "taplo.toml", true),
        ...files,
      ]);
  },
};

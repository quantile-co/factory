// yamllint: YAML files.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const yamllint: RepositoryCheck = {
  name: "yamllint",
  paths: ["*.yaml", "*.yml"],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("yamllint", [
        ...configFlag(repository, "--config-file", ".yamllint.yaml"),
        "--",
        ...files,
      ]);
  },
};

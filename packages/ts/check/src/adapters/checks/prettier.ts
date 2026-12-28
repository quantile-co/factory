// Prettier: the files it knows are formatted.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const prettier: RepositoryCheck = {
  name: "prettier",
  paths: ["."],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("prettier", [
        "--check",
        "--ignore-unknown",
        ...configFlag(repository, "--config", ".prettierrc.json"),
        ...configFlag(repository, "--ignore-path", ".prettierignore"),
        "--",
        ...files,
      ]);
  },
};

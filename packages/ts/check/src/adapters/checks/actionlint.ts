// actionlint: GitHub workflow files.
import type { RepositoryCheck } from "../../services/run.ts";

export const actionlint: RepositoryCheck = {
  name: "actionlint",
  paths: [".github/workflows/*.yaml", ".github/workflows/*.yml"],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("actionlint", ["-pyflakes", "", "--", ...files]);
  },
};

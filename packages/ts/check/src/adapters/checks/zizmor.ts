// zizmor: security audits of GitHub workflow, action and Dependabot files.
// It runs offline, so it reads only the files and never asks GitHub about
// them.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const zizmor: RepositoryCheck = {
  name: "zizmor",
  paths: [
    ".github/workflows/*.yaml",
    ".github/workflows/*.yml",
    ".github/dependabot.yaml",
    ".github/dependabot.yml",
    ":(glob)**/action.yaml",
    ":(glob)**/action.yml",
  ],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("zizmor", [
        "--offline",
        "--no-progress",
        "--quiet",
        ...configFlag(repository, "--config", ".github/zizmor.yaml"),
        "--",
        ...files,
      ]);
  },
};

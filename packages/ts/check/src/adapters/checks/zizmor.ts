// zizmor: security audits of GitHub workflow, action and Dependabot files.
// It runs offline, so it reads only the files and never asks GitHub about
// them, and on its pedantic setting, which also asks for a comment on each
// permission, a concurrency limit on each workflow and a name on each job.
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
        "--pedantic",
        ...configFlag(repository, "--config", ".github/zizmor.yaml"),
        "--",
        ...files,
      ]);
  },
};

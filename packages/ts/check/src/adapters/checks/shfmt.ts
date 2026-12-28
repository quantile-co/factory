// shfmt: shell scripts are formatted. It reads its style from .editorconfig.
import { shellFiles } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const shfmt: RepositoryCheck = {
  name: "shfmt",
  paths: ["."],
  run: ({ repository, tool, paths }) => {
    const files = shellFiles(repository, paths);
    if (files.length > 0) tool.run("shfmt", ["-d", "--", ...files]);
  },
};

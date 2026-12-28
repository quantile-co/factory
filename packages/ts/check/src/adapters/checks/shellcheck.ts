// ShellCheck: shell scripts, by extension or shebang.
import { configFlag, shellFiles } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const shellcheck: RepositoryCheck = {
  name: "shellcheck",
  paths: ["."],
  run: ({ repository, tool, paths }) => {
    const files = shellFiles(repository, paths);
    if (files.length > 0)
      tool.run("shellcheck", [
        ...configFlag(repository, "--rcfile", ".shellcheckrc"),
        "--",
        ...files,
      ]);
  },
};

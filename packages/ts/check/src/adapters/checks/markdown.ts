// markdownlint: Markdown files.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const markdown: RepositoryCheck = {
  name: "markdown",
  paths: ["*.md"],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    // markdownlint-cli2 reads arguments as globs; a leading ':' names one file.
    if (files.length > 0)
      tool.run("markdownlint-cli2", [
        "--no-globs",
        ...configFlag(repository, "--config", ".markdownlint-cli2.jsonc"),
        ...files.map((file) => `:${file}`),
      ]);
  },
};

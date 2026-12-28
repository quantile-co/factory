// clang-format: C and C++ files are formatted.
import { isText } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { generatedFiles } from "../../types/check.ts";

export const clangFormat: RepositoryCheck = {
  name: "clang-format",
  paths: [
    ...["c", "h", "cpp", "hpp", "cc", "hh", "cxx", "hxx"].map(
      (extension) => `*.${extension}`,
    ),
    ...generatedFiles,
  ],
  run: ({ repository, tool, paths }) => {
    const files = repository
      .files(paths, false)
      .filter((file) => isText(repository, file));
    if (files.length > 0)
      tool.run("clang-format", [
        "--style=file",
        "--dry-run",
        "--Werror",
        "--",
        ...files,
      ]);
  },
};

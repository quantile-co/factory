// gofumpt: Go files are formatted.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { goFiles } from "../../types/check.ts";

export const gofumpt: RepositoryCheck = {
  name: "gofumpt",
  paths: goFiles,
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length === 0) return;
    const unformatted = tool.read("gofumpt", ["-extra", "-l", "--", ...files]);
    if (unformatted.trim() !== "")
      throw new CommandFailure(1, "Go formatting differs");
  },
};

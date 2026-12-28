// nixfmt: Nix files are formatted.
import type { RepositoryCheck } from "../../services/run.ts";
import { nixFiles } from "../../types/check.ts";

export const nixfmt: RepositoryCheck = {
  name: "nixfmt",
  paths: nixFiles,
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0) tool.run("nixfmt", ["--check", ...files]);
  },
};

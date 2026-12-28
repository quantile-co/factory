// deadnix: no unused Nix binding.
import type { RepositoryCheck } from "../../services/run.ts";
import { nixFiles } from "../../types/check.ts";

export const deadnix: RepositoryCheck = {
  name: "deadnix",
  paths: nixFiles,
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0) tool.run("deadnix", ["--fail", ...files]);
  },
};

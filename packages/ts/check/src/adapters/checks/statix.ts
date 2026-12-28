// Statix: Nix lints. It checks one path at a time.
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachFile, nixFiles } from "../../types/check.ts";

export const statix: RepositoryCheck = {
  name: "statix",
  paths: nixFiles,
  run: ({ repository, tool, paths }) => {
    forEachFile(repository.files(paths, true), (file) => {
      tool.run("statix", ["check", file]);
    });
  },
};

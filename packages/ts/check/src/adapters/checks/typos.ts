// typos: spelling in source.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const typos: RepositoryCheck = {
  name: "typos",
  paths: ["."],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length > 0)
      tool.run("typos", [
        ...configFlag(repository, "--config", "typos.toml", true),
        "--force-exclude",
        "--",
        ...files,
      ]);
  },
};

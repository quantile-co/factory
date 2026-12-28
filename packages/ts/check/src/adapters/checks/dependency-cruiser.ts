// Dependency Cruiser: the structure rules, which say where a file may live
// and what it may import.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const dependencyCruiser: RepositoryCheck = {
  name: "dependency-cruiser",
  paths: ["apps/ts", "packages/ts"],
  run: ({ repository, tool, paths }) => {
    const directories = paths.filter((path) => repository.exists(path));
    if (directories.length > 0)
      tool.run("pnpm", [
        "exec",
        "depcruise",
        ...configFlag(repository, "--config", ".dependency-cruiser.ts"),
        "--",
        ...directories,
      ]);
  },
};

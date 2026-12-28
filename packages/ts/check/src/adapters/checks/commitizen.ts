// Commitizen: every commit the next push sends has a conventional message.
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const commitizen: RepositoryCheck = {
  name: "commitizen",
  run: ({ repository, tool }) => {
    for (const message of repository.unpushed())
      tool.run("cz", [
        ...configFlag(repository, "--config", ".cz.toml"),
        "check",
        "--message",
        message,
      ]);
  },
};

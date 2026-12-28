// Trivy: vulnerabilities, misconfiguration and licenses in each directory.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const trivy: RepositoryCheck = {
  name: "trivy",
  paths: ["."],
  run: ({ repository, tool, paths }) => {
    for (const directory of paths) {
      if (!repository.exists(directory))
        throw new AppError(
          "invalid",
          `Missing Trivy scan directory: ${directory}`,
        );
      tool.run("trivy", [
        "repo",
        ...configFlag(repository, "--config", "trivy.yaml", true),
        "--",
        directory,
      ]);
    }
  },
};

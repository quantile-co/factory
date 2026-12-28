// TypeScript: the root project type-checks.
import { nodeTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const typescript: RepositoryCheck = {
  name: "typescript",
  run: (project) => {
    nodeTool(project, "tsc", ["--noEmit"]);
  },
};

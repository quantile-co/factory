// TypeScript: the root project type-checks.
import type { RepositoryCheck } from "../../services/run.ts";
import { nodeTool } from "../project-tool.ts";

export const typescript: RepositoryCheck = {
  name: "typescript",
  run: (project) => {
    nodeTool(project, "tsc", ["--noEmit"]);
  },
};

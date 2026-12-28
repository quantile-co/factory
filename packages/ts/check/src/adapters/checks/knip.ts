// Knip: no unused file, export or dependency.
import { nodeTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const knip: RepositoryCheck = {
  name: "knip",
  run: (project) => {
    nodeTool(project, "knip", []);
  },
};

// Knip: no unused file, export or dependency.
import type { RepositoryCheck } from "../../services/run.ts";
import { nodeTool } from "../project-tool.ts";

export const knip: RepositoryCheck = {
  name: "knip",
  run: (project) => {
    nodeTool(project, "knip", []);
  },
};

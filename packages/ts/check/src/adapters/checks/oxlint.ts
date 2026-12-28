// Oxlint: TypeScript and JavaScript lints.
import type { RepositoryCheck } from "../../services/run.ts";
import { nodeTool } from "../project-tool.ts";

export const oxlint: RepositoryCheck = {
  name: "oxlint",
  paths: ["."],
  run: (project) => {
    nodeTool(project, "oxlint", project.paths);
  },
};

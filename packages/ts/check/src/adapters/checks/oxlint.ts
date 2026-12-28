// Oxlint: TypeScript and JavaScript lints.
import { nodeTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const oxlint: RepositoryCheck = {
  name: "oxlint",
  paths: ["."],
  run: (project) => {
    nodeTool(project, "oxlint", project.paths);
  },
};

// Oxfmt: TypeScript, JavaScript and JSON are formatted.
import { nodeTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const oxfmt: RepositoryCheck = {
  name: "oxfmt",
  paths: ["."],
  run: (project) => {
    nodeTool(project, "oxfmt", ["--check", ...project.paths]);
  },
};

// Oxfmt: TypeScript, JavaScript and JSON are formatted.
import type { RepositoryCheck } from "../../services/run.ts";
import { nodeTool } from "../project-tool.ts";

export const oxfmt: RepositoryCheck = {
  name: "oxfmt",
  paths: ["."],
  run: (project) => {
    nodeTool(project, "oxfmt", ["--check", ...project.paths]);
  },
};

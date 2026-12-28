// Oxfmt: TypeScript, JavaScript and JSON are formatted.
import type { RepositoryCheck } from "../../services/run.ts";

export const oxfmt: RepositoryCheck = {
  name: "oxfmt",
  paths: ["."],
  run: ({ tool, paths }) => {
    tool.run("pnpm", ["exec", "oxfmt", "--check", ...paths]);
  },
};

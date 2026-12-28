// Oxlint: TypeScript and JavaScript lints.
import type { RepositoryCheck } from "../../services/run.ts";

export const oxlint: RepositoryCheck = {
  name: "oxlint",
  paths: ["."],
  run: ({ tool, paths }) => {
    tool.run("pnpm", ["exec", "oxlint", ...paths]);
  },
};

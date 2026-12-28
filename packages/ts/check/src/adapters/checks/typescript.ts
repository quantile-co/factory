// TypeScript: the root project type-checks.
import type { RepositoryCheck } from "../../services/run.ts";

export const typescript: RepositoryCheck = {
  name: "typescript",
  run: ({ tool }) => {
    tool.run("pnpm", ["exec", "tsc", "--noEmit"]);
  },
};

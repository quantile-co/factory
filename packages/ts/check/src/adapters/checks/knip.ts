// Knip: no unused file, export or dependency.
import type { RepositoryCheck } from "../../services/run.ts";

export const knip: RepositoryCheck = {
  name: "knip",
  run: ({ tool }) => {
    tool.run("pnpm", ["exec", "knip"]);
  },
};

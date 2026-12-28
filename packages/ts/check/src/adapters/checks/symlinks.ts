import type { RepositoryCheck } from "../../services/run.ts";
// Symlinks: every tracked symlink points at something.
import { failWith } from "../../types/check.ts";

export const symlinks: RepositoryCheck = {
  name: "symlinks",
  run: ({ repository }) => {
    failWith(
      "Broken symlinks",
      repository.tracked().filter((file) => repository.isBrokenSymlink(file)),
    );
  },
};

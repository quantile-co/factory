// Files: the repository's managed files match what Factory would write.
// The factory command gives this check the function, so check never depends
// on the files domain.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const files: RepositoryCheck = {
  name: "files",
  run: ({ repository, files: checkFiles }) => {
    if (checkFiles === undefined)
      throw new AppError(
        "failed",
        "The files check needs a managed-file manifest",
      );
    checkFiles(repository.root);
  },
};

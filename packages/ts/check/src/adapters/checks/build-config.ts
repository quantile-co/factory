// Build config: the lists `factory build config` writes from the
// repository's packages are up to date. The factory command gives this check
// the function, so check never depends on the build domain.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const buildConfig: RepositoryCheck = {
  name: "build-config",
  run: ({ repository, buildConfig: checkLists }) => {
    if (checkLists === undefined)
      throw new AppError(
        "failed",
        "The build-config check needs the factory command's build config",
      );
    checkLists(repository.root);
  },
};

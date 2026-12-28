// Python rules: the lists `factory python rules` writes into pyproject.toml
// are up to date. The factory command gives this check the function, so
// check never depends on the python domain.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { RepositoryCheck } from "../../services/run.ts";

export const pythonRules: RepositoryCheck = {
  name: "python-rules",
  run: ({ repository, pythonRules: checkRules }) => {
    if (checkRules === undefined)
      throw new AppError(
        "failed",
        "The python-rules check needs the factory command's Python rules",
      );
    checkRules(repository.root);
  },
};

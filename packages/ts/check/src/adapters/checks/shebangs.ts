import { isText } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
// Shebangs: every executable text file says what runs it.
import { failWith } from "../../types/check.ts";

export const shebangs: RepositoryCheck = {
  name: "shebangs",
  run: ({ repository }) => {
    failWith(
      "Executable files without a shebang",
      repository
        .executables()
        .filter(
          (file) =>
            repository.exists(file) &&
            isText(repository, file) &&
            !repository.head(file, 2).startsWith("#!"),
        ),
    );
  },
};

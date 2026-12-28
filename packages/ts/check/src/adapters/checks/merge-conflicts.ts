import { isText } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
// Merge conflicts: no conflict marker Git wrote is left in a file.
import { failWith } from "../../types/check.ts";

// Every conflict Git writes opens and closes with a labeled marker; the
// "=======" between them is also a Markdown heading underline, so it is not one.
const conflictMarker = /^(?:<{7}|>{7}) /u;

export const mergeConflicts: RepositoryCheck = {
  name: "merge-conflicts",
  paths: ["."],
  run: ({ repository, paths }) => {
    failWith(
      "Merge conflict markers",
      repository
        .files(paths, false)
        .filter((file) => isText(repository, file))
        .flatMap((file) =>
          (repository.read(file) ?? "")
            .split("\n")
            .flatMap((line, index) =>
              conflictMarker.test(line) ? [`${file}:${index + 1}`] : [],
            ),
        ),
    );
  },
};

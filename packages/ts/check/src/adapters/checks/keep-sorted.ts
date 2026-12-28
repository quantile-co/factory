// keep-sorted: every marked block is sorted.
import { isText } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

// Split, so keep-sorted never reads this file's own source as a block.
const sortedBlock = ["keep-sorted", "start"].join(" ");

export const keepSorted: RepositoryCheck = {
  name: "keep-sorted",
  paths: ["."],
  run: ({ repository, tool, paths }) => {
    const files = repository
      .files(paths, false)
      .filter(
        (file) =>
          isText(repository, file) &&
          (repository.read(file) ?? "").includes(sortedBlock),
      );
    if (files.length > 0) tool.run("keep-sorted", ["--mode", "lint", ...files]);
  },
};

import type { RepositoryCheck } from "../../services/run.ts";
// Large files: nothing over the limit unless Git LFS stores it.
import { failWith } from "../../types/check.ts";

const largeFileKb = 1200;

export const largeFiles: RepositoryCheck = {
  name: "large-files",
  paths: ["."],
  run: ({ repository, paths }) => {
    const files = repository.files(paths, false);
    // Git LFS stores these outside the repository, so their size is fine.
    const lfs = repository.lfs(files);
    failWith(
      `Files over ${largeFileKb} KB; store them with Git LFS or leave them out`,
      files.filter(
        (file) => !lfs.has(file) && repository.size(file) > largeFileKb * 1024,
      ),
    );
  },
};

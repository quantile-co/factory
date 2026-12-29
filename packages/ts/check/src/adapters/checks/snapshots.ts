// Snapshots: every file in a __snapshots__ folder is named by a test next to
// the folder, since no test runner notices the file a deleted test left behind.
import { findUnusedSnapshots } from "../../services/find-unused-snapshots.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { failWith } from "../../types/check.ts";

export const snapshots: RepositoryCheck = {
  name: "snapshots",
  paths: [
    ":(glob)**/__snapshots__/*",
    "*.test.ts",
    "*.test.tsx",
    ":(glob)**/test_*.py",
  ],
  run: ({ repository, paths }) => {
    failWith(
      "No test names these snapshot files; delete them, or name them in the test they belong to",
      findUnusedSnapshots(
        repository.files(paths, true).map((path) => ({
          path,
          text: path.includes("/__snapshots__/")
            ? undefined
            : repository.read(path),
        })),
      ),
    );
  },
};

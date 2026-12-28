import type { RepositoryCheck } from "../../services/run.ts";
// Case conflicts: no two paths, or their directories, differ only in case,
// which a case-insensitive file system such as macOS's cannot check out.
import { failWith } from "../../types/check.ts";

export const caseConflicts: RepositoryCheck = {
  name: "case-conflicts",
  run: ({ repository }) => {
    const byCase = new Map<string, Set<string>>();
    for (const file of repository.tracked()) {
      const parts = file.split("/");
      for (let length = 1; length <= parts.length; length += 1) {
        const path = parts.slice(0, length).join("/");
        const key = path.toLowerCase();
        byCase.set(key, (byCase.get(key) ?? new Set()).add(path));
      }
    }
    failWith(
      "Paths that differ only in case",
      [...byCase.values()]
        .filter((paths) => paths.size > 1)
        .map((paths) => [...paths].sort().join(", ")),
    );
  },
};

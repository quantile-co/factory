// Are the types wrong: each published package's types resolve for a user
// who imports it. With publint it replaces the pack tests.
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachPackedPackage } from "../pnpm-packer.ts";

export const attw: RepositoryCheck = {
  name: "attw",
  run: ({ repository, tool }) => {
    forEachPackedPackage(repository, tool, ({ hasExports, tarball }) => {
      // A package without exports, such as a binary, has no types to resolve.
      if (hasExports)
        tool.run("pnpm", ["exec", "attw", "--profile", "esm-only", tarball]);
    });
  },
};

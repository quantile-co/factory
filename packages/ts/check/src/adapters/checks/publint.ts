// publint: each published package's package.json names files the package
// holds, in a form every tool reads. With attw it replaces the pack tests.
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachPackedPackage } from "../pnpm-packer.ts";

export const publint: RepositoryCheck = {
  name: "publint",
  run: ({ repository, tool }) => {
    forEachPackedPackage(repository, tool, ({ tarball }) => {
      tool.run("pnpm", ["exec", "publint", "run", "--strict", tarball]);
    });
  },
};

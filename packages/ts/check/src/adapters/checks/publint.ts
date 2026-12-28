// publint: each published package's package.json names files the package
// holds, in a form every tool reads. With attw it replaces the pack tests.
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachPackedPackage } from "../pnpm-packer.ts";
import { nodeTool } from "../project-tool.ts";

export const publint: RepositoryCheck = {
  name: "publint",
  run: (project) => {
    const { repository, tool } = project;
    forEachPackedPackage(repository, tool, ({ tarball }) => {
      nodeTool(project, "publint", ["run", "--strict", tarball]);
    });
  },
};

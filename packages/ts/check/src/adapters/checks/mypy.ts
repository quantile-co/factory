// mypy: Python types. The packages under apps/py and packages/py are checked
// together in the uv workspace, so each resolves the others' imports. Every
// other Python file is checked on its own, so unrelated scripts never clash
// as one module.
import { pythonTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachFile, pythonFiles } from "../../types/check.ts";

const workspace = ["apps/py/", "packages/py/"];

const packaged = (file: string): boolean =>
  workspace.some((directory) => file.startsWith(directory));

export const mypy: RepositoryCheck = {
  name: "mypy",
  paths: pythonFiles,
  run: (project) => {
    const { repository, tool, paths } = project;
    const files = repository.files(paths, true);
    const flags = [
      ...configFlag(repository, "--config-file", "mypy.ini"),
      "--cache-dir",
      "/dev/null",
    ];
    const packages = files.filter(packaged);
    // One entry for the workspace, then one for each file outside it.
    const runs = [
      ...(packages.length > 0 ? [""] : []),
      ...files.filter((file) => !packaged(file)),
    ];
    forEachFile(runs, (file) => {
      if (file === "")
        pythonTool(project, "mypy", [...flags, "--", ...packages]);
      else
        tool.run("mypy", [
          ...flags,
          "--namespace-packages",
          "--explicit-package-bases",
          "--",
          file,
        ]);
    });
  },
};

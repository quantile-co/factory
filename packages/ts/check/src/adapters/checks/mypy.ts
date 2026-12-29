// mypy: Python types. The packages under apps/py and packages/py are checked
// together in the uv workspace, so each resolves the others' imports. Every
// other Python file is checked on its own, so unrelated scripts never clash
// as one module. In a repository with a uv workspace those run with its mypy
// too, so the root conftest.py finds pytest.
import { pythonTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachFile, pythonFiles } from "../../types/check.ts";

/** A package's own code: `packages/py/shop/src`, of a file below it. */
const source = /^(?:apps|packages)\/py\/[^/]+\/src(?=\/)/u;

const packaged = (file: string): boolean =>
  file.startsWith("apps/py/") || file.startsWith("packages/py/");

// A file outside a package's src is named by its path from the root, so two
// packages may each have a tests/conftest.py.
const alone = ["--namespace-packages", "--explicit-package-bases"];

/** The src folder of every package that has a file in `files`. */
function sources(files: readonly string[]): string {
  const found = files.flatMap((file) => source.exec(file)?.[0] ?? []);
  return [...new Set(found)].join(":");
}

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
      ...alone,
      "--",
    ];
    const packages = files.filter(packaged);
    // One entry for the workspace, then one for each file outside it.
    const runs = [
      ...(packages.length > 0 ? [""] : []),
      ...files.filter((file) => !packaged(file)),
    ];
    forEachFile(runs, (file) => {
      if (file === "")
        pythonTool(project, "mypy", [...flags, ...packages], {
          env: { MYPYPATH: sources(packages) },
        });
      else if (repository.exists("pyproject.toml"))
        pythonTool(project, "mypy", [...flags, file]);
      else tool.run("mypy", [...flags, file]);
    });
  },
};

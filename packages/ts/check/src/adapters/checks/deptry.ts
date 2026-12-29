// deptry: every import in a Python package is a dependency it declares, and
// every dependency is used. One package at a time.
import { pythonTool } from "@quantile-co/factory-runner/adapters/project-tool.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachFile } from "../../types/check.ts";

const manifest = "/pyproject.toml";

export const deptry: RepositoryCheck = {
  name: "deptry",
  paths: [
    ":(glob)apps/py/*/pyproject.toml",
    ":(glob)packages/py/*/pyproject.toml",
  ],
  run: (project) => {
    const { repository, paths } = project;
    forEachFile(repository.files(paths, true), (file) => {
      pythonTool(project, "deptry", ["src"], {
        directory: file.slice(0, -manifest.length),
      });
    });
  },
};

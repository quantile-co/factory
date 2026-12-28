// golangci-lint: Go lints, each module once.
import { join } from "node:path";
import { configFlag } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { generatedFiles } from "../../types/check.ts";
import { goEnvironment } from "../tool-environment.ts";

export const golangciLint: RepositoryCheck = {
  name: "golangci-lint",
  run: ({ repository, tool }) => {
    // `./...` stops at nested modules on its own.
    const modules = repository.files(
      ["go.mod", "**/go.mod", ...generatedFiles],
      false,
    );
    for (const manifest of modules)
      tool.run(
        "golangci-lint",
        [
          "run",
          ...configFlag(repository, "--config", ".golangci.yml", true),
          "--modules-download-mode",
          "readonly",
          "./...",
        ],
        {
          cwd: join(repository.root, manifest, ".."),
          env: { ...goEnvironment, GOWORK: "off" },
        },
      );
  },
};

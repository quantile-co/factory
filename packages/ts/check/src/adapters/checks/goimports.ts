// goimports: Go imports are grouped and sorted.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { goFiles } from "../../types/check.ts";
import { goEnvironment } from "../tool-environment.ts";

const moduleLine = /^module\s+(?<name>\S+)/mu;

export const goimports: RepositoryCheck = {
  name: "goimports",
  paths: goFiles,
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    if (files.length === 0) return;
    // Group the module's own imports apart from third-party ones.
    const goModule = moduleLine.exec(repository.read("go.mod") ?? "")?.groups
      ?.name;
    const unformatted = tool.read(
      "goimports",
      [
        ...(goModule === undefined ? [] : ["-local", goModule]),
        "-l",
        "--",
        ...files,
      ],
      { env: { ...goEnvironment, GOPROXY: "off" } },
    );
    if (unformatted.trim() !== "")
      throw new CommandFailure(1, "Go imports differ");
  },
};

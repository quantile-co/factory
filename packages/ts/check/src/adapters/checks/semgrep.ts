// Semgrep: the repository's own rules under .semgrep.
import type { RepositoryCheck } from "../../services/run.ts";
import { semgrepEnvironment } from "../tool-environment.ts";

export const semgrep: RepositoryCheck = {
  name: "semgrep",
  paths: ["."],
  run: ({ tool, paths }) => {
    tool.run(
      "semgrep",
      [
        "scan",
        "--config",
        ".semgrep",
        "--metrics",
        "off",
        "--no-rewrite-rule-ids",
        "--jobs",
        "1",
        "--error",
        "--strict",
        "--scan-unknown-extensions",
        "--quiet",
        "--",
        ...paths,
      ],
      { env: semgrepEnvironment },
    );
  },
};

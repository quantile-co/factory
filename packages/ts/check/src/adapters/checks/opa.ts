// OPA: Rego policy tests pass.
import type { RepositoryCheck } from "../../services/run.ts";

export const opa: RepositoryCheck = {
  name: "opa",
  paths: ["*.rego"],
  run: ({ repository, tool, paths }) => {
    const files = repository.files(paths, true);
    // Rego files alone, so OPA never loads incidental JSON or YAML as data.
    if (files.some((file) => file.endsWith("_test.rego")))
      tool.run("opa", ["test", "--fail-on-empty", ...files]);
  },
};

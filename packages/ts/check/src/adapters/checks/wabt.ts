// WABT: WebAssembly text files assemble.
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachFile } from "../../types/check.ts";

export const wabt: RepositoryCheck = {
  name: "wabt",
  paths: ["*.wat"],
  run: ({ repository, tool, paths }) => {
    forEachFile(repository.files(paths, true), (file) => {
      tool.run("wat2wasm", ["--output=/dev/null", "--", file]);
    });
  },
};

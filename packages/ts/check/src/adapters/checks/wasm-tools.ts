// wasm-tools: WebAssembly binaries are valid.
import type { RepositoryCheck } from "../../services/run.ts";
import { forEachFile } from "../../types/check.ts";

export const wasmTools: RepositoryCheck = {
  name: "wasm-tools",
  paths: ["*.wasm"],
  run: ({ repository, tool, paths }) => {
    forEachFile(repository.files(paths, true), (file) => {
      tool.run("wasm-tools", ["validate", "--", file]);
    });
  },
};

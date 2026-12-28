// clang-tidy: C and C++ lints, for the files the compilation database names.
import { resolve } from "node:path";
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { isText } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";
import { generatedFiles } from "../../types/check.ts";

const database = "compile_commands.json";

interface Compiled {
  readonly directory: string;
  readonly file: string;
}

function isCompiled(entry: unknown): entry is Compiled {
  if (typeof entry !== "object" || entry === null) return false;
  if (!("directory" in entry) || !("file" in entry)) return false;
  return typeof entry.directory === "string" && typeof entry.file === "string";
}

/** The files a compilation database compiles, by absolute path. */
function compiledFiles(source: string | undefined): ReadonlySet<string> {
  if (source === undefined)
    throw new CommandFailure(
      1,
      `clang-tidy needs ${database} in the repository root`,
    );
  const entries: unknown = JSON.parse(source);
  const files = Array.isArray(entries)
    ? entries
        .filter(isCompiled)
        .map((entry) => resolve(entry.directory, entry.file))
    : [];
  if (!Array.isArray(entries) || files.length !== entries.length)
    throw new CommandFailure(1, `${database} has no valid entries`);
  return new Set(files);
}

export const clangTidy: RepositoryCheck = {
  name: "clang-tidy",
  paths: [
    ...["c", "cpp", "cc", "cxx"].map((extension) => `*.${extension}`),
    ...generatedFiles,
  ],
  run: ({ repository, tool, paths }) => {
    const files = repository
      .files(paths, false)
      .filter((file) => isText(repository, file));
    if (files.length === 0) return;
    // Without an entry clang-tidy guesses flags and reports false results.
    const compiled = compiledFiles(repository.read(database));
    const missing = files.filter(
      (file) => !compiled.has(resolve(repository.root, file)),
    );
    if (missing.length > 0)
      throw new CommandFailure(
        1,
        `No ${database} entry for:\n${missing.join("\n")}`,
      );
    // Arguments after `--` would replace the database's compile flags.
    tool.run("clang-tidy", ["-p", ".", ...files]);
  },
};

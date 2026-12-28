// EditorConfig: tracked text files follow .editorconfig, minus what the
// checker's own config excludes.
import { CommandFailure } from "@quantile-co/factory-runner/types/command-failure.ts";
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import { isText, type Repository } from "../../services/repository.ts";
import type { RepositoryCheck } from "../../services/run.ts";

const checkerConfig = ".editorconfig-checker.json";

function exclusions(repository: Repository): RegExp[] {
  const source = repository.read(checkerConfig);
  if (source === undefined) return [];
  const config: unknown = JSON.parse(source);
  const listed: unknown =
    typeof config === "object" && config !== null && "Exclude" in config
      ? config.Exclude
      : [];
  if (
    !Array.isArray(listed) ||
    !listed.every((pattern) => typeof pattern === "string")
  )
    throw new AppError("invalid", `${checkerConfig} Exclude must list strings`);
  // The repository's own config names these patterns.
  return listed.map((pattern) => new RegExp(pattern, "u"));
}

export const editorconfig: RepositoryCheck = {
  name: "editorconfig",
  paths: [],
  run: ({ repository, tool, paths }) => {
    const excluded = exclusions(repository);
    const untracked = paths.filter((path) => !repository.isTracked(path));
    if (untracked.length > 0)
      throw new CommandFailure(
        1,
        `EditorConfig checks tracked files only:\n${untracked.join("\n")}`,
      );
    const files = repository
      .files(paths.length > 0 ? paths : ["."], false)
      .filter(
        (file) =>
          isText(repository, file) &&
          !excluded.some((pattern) => pattern.test(file)),
      );
    if (files.length > 0)
      tool.run("editorconfig-checker", [
        ...(repository.exists(checkerConfig) ? ["-config", checkerConfig] : []),
        "--",
        ...files,
      ]);
  },
};
